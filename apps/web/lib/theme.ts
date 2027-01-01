/** The two themes. The choice is a cookie, so the server sends the right colours at once and the page never flashes. */
export type Theme = "dark" | "light";
export const THEME_COOKIE = "lm_theme";
export const themeOf = (v: string | undefined): Theme => (v === "light" ? "light" : "dark");
/** The browser's own bar on a phone. */
export const BAR: Record<Theme, string> = { dark: "#12142b", light: "#f3f4f9" };
