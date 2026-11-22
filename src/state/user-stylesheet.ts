import { userStylesheetPath, watchStylesheet } from "../services/user-stylesheet.ts";
import { shellRuntime } from "./runtime.ts";

/** Applies the user's stylesheet while the shell runs. */
export const userStylesheet = shellRuntime.atom(watchStylesheet(userStylesheetPath));
