import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkMenuButton } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { type Command, commands, runCommand } from "../../../state/commands.ts";
import { BarDropdown } from "../../components/bar-dropdown.tsx";
import { theme } from "../../theme.ts";

// GNOME's menu rows: regular weight, rounded, lit on hover and keyboard focus.
const row = css`
  min-height: 0;
  padding: 9px 12px;
  border-radius: 12px;
  font-weight: normal;

  &:hover,
  &:focus-visible {
    background-color: ${theme.rowHoverBg};
  }
`;

/** The bar's command menu: a button that drops down a list of commands. */
export function CommandMenu() {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <GtkMenuButton
      iconName="view-app-grid-symbolic"
      tooltipText="Commands"
      accessibleLabel="Commands"
      hasFrame={false}
      active={isOpen}
      onNotifyActive={setIsOpen}
      popover={
        <BarDropdown size="menu" name="hydatos-command-menu">
          <GtkBox orientation={Gtk.Orientation.VERTICAL} widthRequest={220}>
            {[...commands].map(([commandId, command]) => (
              <CommandItem
                key={commandId}
                commandId={commandId}
                command={command}
                onRun={() => setIsOpen(false)}
              />
            ))}
          </GtkBox>
        </BarDropdown>
      }
    />
  );
}

function CommandItem(props: { commandId: string; command: Command; onRun: () => void }) {
  const result = useAtomValue(runCommand(props.commandId));
  const run = useAtomSet(runCommand(props.commandId));

  const failure = AsyncResult.matchWithError(result, {
    onInitial: () => null,
    onSuccess: () => null,
    onError: (error) => `${props.command.label} failed: ${error.message}`,
    onDefect: () => `${props.command.label} failed`,
  });

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL}>
      <GtkButton
        cssClasses={["flat", "hydatos-command", row]}
        accessibleLabel={props.command.label}
        onClicked={() => {
          run();
          props.onRun();
        }}
      >
        <GtkBox spacing={10}>
          <GtkImage iconName={props.command.iconName} />
          <GtkLabel label={props.command.label} xalign={0} />
        </GtkBox>
      </GtkButton>
      {failure !== null && (
        <GtkLabel
          label={failure}
          cssClasses={["error", "caption"]}
          xalign={0}
          wrap
          marginStart={38}
          marginEnd={12}
          marginBottom={6}
        />
      )}
    </GtkBox>
  );
}
