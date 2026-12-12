/** Pick an unused initial account name without replacing an existing login. */
export function initialChannelName(lines: readonly { line: string }[], prefix: "fb" | "tg", base: string): string {
  const taken = new Set(lines.map((line) => line.line));
  let name = base;
  for (let suffix = 2; taken.has(`${prefix}-${name}`); suffix += 1) name = `${base}-${suffix}`;
  return name;
}

export type ChannelOnboarding = {
  defaultName: string;
  onConnected: (line: string, warning?: string) => Promise<void>;
};
