import { createContext, useContext } from "react";

/** The path of the page being drawn (`/zh-Hans`), the same at build time and in the browser. */
export const PagePath = createContext("/en");
export const usePagePath = () => useContext(PagePath);
