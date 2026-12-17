// Fails CI on high or critical advisories in production dependencies, except documented exceptions.
import { execFileSync } from 'node:child_process';

// Package name → why it is accepted. Re-check monthly; remove once a fixed version fits the ranges.
const ACCEPTED: Record<string, string> = {
  tar: 'optional peer of @sap/cds (^7) and used by UI5 tooling; the fix needs tar 8; build-time only, no untrusted archives',
};

interface Advisory {
  severity: string;
}
interface Vulnerability {
  name: string;
  severity: string;
  via: (string | Advisory)[];
}
interface AuditReport {
  vulnerabilities?: Record<string, Vulnerability>;
}

const runAudit = (): string => {
  try {
    return execFileSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8' });
  } catch (error) {
    // npm audit exits with 1 when it finds anything; the JSON report is still on stdout
    const stdout = (error as { stdout?: unknown }).stdout;
    if (typeof stdout === 'string' && stdout !== '') return stdout;
    throw error;
  }
};

const BLOCKING_SEVERITIES = new Set(['high', 'critical']);
const vulnerabilities = Object.values(
  (JSON.parse(runAudit()) as AuditReport).vulnerabilities ?? {},
);

// An entry with an advisory object in `via` is the vulnerable package itself;
// entries that only list package names in `via` merely depend on one.
const blocking = vulnerabilities.filter(
  (v) =>
    !(v.name in ACCEPTED) &&
    v.via.some((via) => typeof via !== 'string' && BLOCKING_SEVERITIES.has(via.severity)),
);

for (const v of vulnerabilities.filter((v) => v.name in ACCEPTED)) {
  console.warn(`accepted: ${v.name} (${v.severity}): ${ACCEPTED[v.name] ?? ''}`);
}
if (blocking.length > 0) {
  for (const v of blocking) console.error(`blocking: ${v.name} (${v.severity})`);
  process.exit(1);
}
console.log('No blocking advisories in production dependencies.');
