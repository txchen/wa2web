import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { Controls } from "./output/ui/Controls";
import { installBrowserBack } from "./input/browserBack";
import "./styles.css";
import "./output/ui/system.css";

installBrowserBack();
createRoot(document.getElementById("root")!).render(<Controls><App /></Controls>);
