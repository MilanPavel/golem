/**
 * CLI version, the daemon version on the next line when the daemon answered, and an `install`
 * line when golem runs from the desktop app.
 */
export function formatCliVersion(cli: string, daemon: string | null, install: string | null = null): string {
  const lines = [`golem ${cli}`];
  if (daemon !== null && daemon.length > 0) {
    lines.push(`daemon ${daemon}`);
  }
  if (install !== null) {
    lines.push(`install ${install}`);
  }
  return lines.join("\n");
}
