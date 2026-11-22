import { createRoot } from "@gtkx/react";
import { Shell } from "./ui/shell.tsx";

// Layer-shell is already loaded, so keep the preload out of the apps the shell launches.
delete process.env.LD_PRELOAD;

createRoot().render(<Shell />);
