//! Checks a password through PAM for the lock screen. See "PAM helper" in docs/development.md.
//!
//! Usage: `hydatos-shell-pam <username>`, with the password on stdin exactly as typed, up to EOF
//! and without a trailing newline. Exits 0 when PAM accepts it, 1 when the password is wrong, and
//! 2 when the check couldn't be made or the account itself is refused, with the reason on stderr.

#![forbid(unsafe_code)]

use std::ffi::{CStr, CString};
use std::io::Read;
use std::path::Path;
use std::process::ExitCode;

use pam_client2::{Context, ConversationHandler, ErrorCode, Flag};
use zeroize::Zeroizing;

/// The first service with a file in either folder wins. Linux-PAM reads /etc/pam.d first,
/// then the vendor folder, /usr/lib/pam.d on distros that use one.
const SERVICES: [&str; 4] = [
    "hydatos-shell", // shipped by Hydatos
    "system-auth",   // Fedora, Arch, freedesktop-sdk
    "common-auth",   // Debian, Ubuntu
    "login",
];
const SERVICE_DIRS: [&str; 2] = ["/etc/pam.d", "/usr/lib/pam.d"];

/// Linux-PAM's `PAM_MAX_RESP_SIZE`, which counts the closing NUL byte, so the longest
/// password PAM takes is one byte shorter.
const MAX_RESPONSE_SIZE: usize = 512;

/// Why a check didn't pass, which decides the exit code.
enum Failure {
    /// The password is wrong. Exits 1.
    Refused(String),
    /// Anything else, like a missing PAM service, a module asking something the lock screen
    /// can't answer, or an expired or locked account. Exits 2.
    Broken(String),
}

impl From<String> for Failure {
    fn from(reason: String) -> Self {
        Self::Broken(reason)
    }
}

impl From<&str> for Failure {
    fn from(reason: &str) -> Self {
        Self::Broken(reason.into())
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(Failure::Refused(reason)) => {
            eprintln!("{reason}");
            ExitCode::from(1)
        }
        Err(Failure::Broken(reason)) => {
            eprintln!("{reason}");
            ExitCode::from(2)
        }
    }
}

fn run() -> Result<(), Failure> {
    let mut args = std::env::args_os().skip(1);
    let (Some(username), None) = (args.next(), args.next()) else {
        return Err("Usage: hydatos-shell-pam <username>, with the password on stdin".into());
    };

    let username = username
        .into_string()
        .map_err(|_| "The username isn't valid UTF-8")?;

    authenticate(&username, read_password()?)
}

/// Reads the password from stdin. Refuses it if it's too long for PAM or holds a NUL byte, since
/// no account's password can.
fn read_password() -> Result<Zeroizing<CString>, Failure> {
    // Reserving the whole limit up front keeps the buffer from growing, which would leave an
    // unwiped copy behind.
    let mut password = Zeroizing::new(Vec::with_capacity(MAX_RESPONSE_SIZE));

    std::io::stdin()
        .take(MAX_RESPONSE_SIZE as u64)
        .read_to_end(&mut password)
        .map_err(|error| format!("Reading the password: {error}"))?;

    if password.len() == MAX_RESPONSE_SIZE || password.contains(&0) {
        return Err(Failure::Refused(
            "The password is too long or holds a NUL byte".into(),
        ));
    }

    // Sized exactly for the bytes and the closing NUL, so CString keeps this buffer instead of
    // shrinking it into a new one, which would also leave an unwiped copy behind.
    let mut bytes = Vec::with_capacity(password.len() + 1);
    bytes.extend_from_slice(&password);

    let password = CString::new(bytes).expect("checked for NUL above");
    Ok(Zeroizing::new(password))
}

fn authenticate(username: &str, password: Zeroizing<CString>) -> Result<(), Failure> {
    let service = SERVICES
        .into_iter()
        .find(|service| {
            SERVICE_DIRS
                .iter()
                .any(|dir| Path::new(dir).join(service).exists())
        })
        .ok_or("No PAM service found for the lock screen")?;
    let broken = |error: pam_client2::Error| Failure::Broken(format!("{service}: {error}"));

    let mut context = Context::new(service, Some(username), PasswordConversation::new(password))
        .map_err(broken)?;
    context
        .authenticate(Flag::DISALLOW_NULL_AUTHTOK)
        .map_err(|error| match error.code() {
            // What modules return for a wrong password, including after too many wrong ones.
            ErrorCode::AUTH_ERR | ErrorCode::CRED_INSUFFICIENT | ErrorCode::MAXTRIES => {
                Failure::Refused(format!("{service}: {error}"))
            }
            _ => broken(error),
        })?;

    match context.acct_mgmt(Flag::DISALLOW_NULL_AUTHTOK) {
        // An expired password still proves who you are. Changing it isn't the lock screen's
        // job, and refusing would leave the session locked for good.
        Err(error) if error.code() == ErrorCode::NEW_AUTHTOK_REQD => Ok(()),
        result => result.map_err(broken),
    }
}

/// Answers the first hidden prompt with the password and refuses retries so PAM modules that
/// re-prompt on failure (such as `pam_systemd_home`) don't replay the same wrong password and
/// trip rate limits in a single check.
///
/// pam-client2 copies the answer into memory that PAM owns and wipes, but drops the `CString`
/// it's given without wiping it. Safe Rust can't avoid that one short-lived copy.
struct PasswordConversation {
    password: Option<Zeroizing<CString>>,
}

impl PasswordConversation {
    fn new(password: Zeroizing<CString>) -> Self {
        Self {
            password: Some(password),
        }
    }
}

impl ConversationHandler for PasswordConversation {
    fn prompt_echo_on(&mut self, _prompt: &CStr) -> Result<CString, ErrorCode> {
        // A visible prompt asks for something other than the password, like a username,
        // which the lock screen can't answer.
        Err(ErrorCode::CONV_ERR)
    }

    fn prompt_echo_off(&mut self, _prompt: &CStr) -> Result<CString, ErrorCode> {
        let password = self.password.take().ok_or(ErrorCode::CONV_ERR)?;
        Ok(CString::clone(&password))
    }

    fn text_info(&mut self, message: &CStr) {
        eprintln!("{}", message.to_string_lossy());
    }

    fn error_msg(&mut self, message: &CStr) {
        eprintln!("{}", message.to_string_lossy());
    }
}
