import { createRoot } from "react-dom/client";
import EyeDiagnostics from "./EyeDiagnostics";

if (import.meta.env.DEV) createRoot(document.getElementById("root")).render(<EyeDiagnostics />);
