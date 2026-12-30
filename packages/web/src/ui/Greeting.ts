/** The name that the server gives a person who typed none (`Auth.ts`). */
export const NO_NAME = "Owner";

/** What to call a person in a greeting; "" when they gave no name. */
export const firstName = (name: string): string => {
  const whole = name.trim();

  return whole === NO_NAME ? "" : (whole.split(/\s+/)[0] ?? "");
};

const wordsAt = (at: Date): string => {
  const hour = at.getHours();
  const day = at.getDay();

  if (hour < 5 || hour >= 23) return "Up late";

  if (hour >= 18) return "Good evening";

  if (day === 6) return "Happy Saturday";

  if (day === 0) return "Happy Sunday";

  return hour < 12 ? "Good morning" : "Good afternoon";
};

/** The title of Home, by this device's clock. The Mac app says the same (`greeting` in `home.rs`). */
export const greeting = (at: number, name: string): string => {
  const words = wordsAt(new Date(at));
  const first = firstName(name);

  return `${words}${first === "" ? "" : `, ${first}`}${words === "Up late" ? "?" : ""}`;
};
