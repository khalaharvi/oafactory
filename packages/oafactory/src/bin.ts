#!/usr/bin/env node
// node:sqlite still prints an ExperimentalWarning on Node 22; it is noise for a CLI.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === 'string' ? warning : warning.message;
  if (text.includes('SQLite is an experimental feature')) return;
  (emit as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

// `oafactory scoreboard | head` closes the pipe early; that is not an error worth a stack trace.
process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(0); else throw e; });

// Give each IPv6/IPv4 connection attempt time to finish on networks where IPv6 is broken.
const { widenConnectAttempts } = await import('./network.js');
widenConnectAttempts();

const { main } = await import('./cli.js');
process.exitCode = await main(process.argv.slice(2));
