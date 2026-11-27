// Shell-mode job runner. Only usable when ALLOW_SHELL_COMMANDS=true, because
// it executes an admin-supplied command line inside the container.
import { spawn } from 'node:child_process';
import { config } from '../libs/config.js';
import { isIPv4 } from '../libs/validate.js';
import { parseDdnsResponse } from './ddns.js';

const MAX_OUTPUT = 16 * 1024;
const SECRET_ENV = ['SESSION_SECRET', 'ENCRYPTION_KEY', 'SETUP_TOKEN'];

/** Replace {{IP}} with the live IP. The IP is validated so it cannot inject shell syntax. */
export function renderCommand(raw, ip) {
  if (!isIPv4(ip)) throw new Error('No valid public IP available');
  return String(raw).replaceAll('{{IP}}', ip);
}

/**
 * Run a command. Resolves { status, message, ip, exitCode, output } and never
 * throws. If the output looks like a Namecheap interface-response, its
 * ErrCount decides success; otherwise the exit code does.
 */
export function runShell(raw, ip, { timeoutMs = config.shellTimeoutMs, allow = config.allowShell } = {}) {
  return new Promise((resolve) => {
    if (!allow) return resolve({ status: 'error', message: 'Shell commands are disabled (ALLOW_SHELL_COMMANDS=false)', ip });
    let cmd;
    try {
      cmd = renderCommand(raw, ip);
    } catch (err) {
      return resolve({ status: 'error', message: err.message, ip });
    }
    const isWin = process.platform === 'win32';
    // Don't hand the app's own secrets to the command (its output lands in the activity log).
    const env = { ...process.env };
    for (const k of SECRET_ENV) delete env[k];
    const child = isWin
      ? spawn('cmd.exe', ['/d', '/s', '/c', cmd], { windowsHide: true, windowsVerbatimArguments: true, env })
      : // detached => own process group, so a timeout can kill the whole tree.
        spawn('/bin/sh', ['-c', cmd], { detached: true, env });

    // Kill the shell AND its children (killing only the shell leaves e.g.
    // a hung curl running and holding the pipes open).
    const killTree = () => {
      try {
        if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
        else process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };

    let output = '';
    let truncated = false;
    const append = (chunk) => {
      if (output.length >= MAX_OUTPUT) {
        truncated = true;
        return;
      }
      output += chunk.toString('utf8');
      if (output.length > MAX_OUTPUT) {
        output = output.slice(0, MAX_OUTPUT);
        truncated = true;
      }
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ status: 'error', message: `Failed to start: ${err.message}`, ip, exitCode: null, output });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (truncated) output += '\n…[output truncated]';
      if (timedOut) {
        return resolve({ status: 'error', message: `Timed out after ${timeoutMs} ms`, ip, exitCode: code, output });
      }
      if (output.includes('<interface-response')) {
        const xmlStart = output.indexOf('<');
        const parsed = parseDdnsResponse(output.slice(xmlStart));
        return resolve({
          status: parsed.ok ? 'ok' : 'error',
          message: parsed.ok ? `Namecheap accepted update (${parsed.ip || ip})` : parsed.errors.join('; '),
          ip,
          exitCode: code,
          output,
        });
      }
      resolve({
        status: code === 0 ? 'ok' : 'error',
        message: code === 0 ? 'Command exited 0' : `Command exited with code ${code}`,
        ip,
        exitCode: code,
        output,
      });
    });
  });
}
