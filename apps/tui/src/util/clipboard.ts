// OSC 52 clipboard (DESIGN §12; plan P12-11): `y` copies the selected item's text. Works over SSH; inside tmux the
// sequence is wrapped in a DCS passthrough so it reaches the outer terminal.
export const OSC52_MAX = 74_994; // common terminal limit on the base64 payload (~100 KB of text)

export function osc52(text: string, env: Record<string, string | undefined> = process.env): string {
  let b64 = Buffer.from(text, "utf8").toString("base64");
  if (b64.length > OSC52_MAX) b64 = b64.slice(0, OSC52_MAX - (OSC52_MAX % 4));
  const seq = `\x1b]52;c;${b64}\x07`;
  const ST = "\x1b\\"; // string terminator
  return env.TMUX ? `\x1bPtmux;${seq.replaceAll("\x1b", "\x1b\x1b")}${ST}` : seq;
}

export function copyToClipboard(text: string, write: (s: string) => void = (s) => process.stdout.write(s)): void {
  write(osc52(text));
}
