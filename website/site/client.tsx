import { StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { Page, type Route } from "./pages";
import "./global.css";

// The page was rendered at build time; the route it was rendered for travels in the page, so the
// first render here draws exactly the same tree.
const route = JSON.parse(document.getElementById("lp-route")!.textContent!) as Route;
hydrateRoot(document.getElementById("root")!, <StrictMode><Page {...route} /></StrictMode>);
