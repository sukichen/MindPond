#!/usr/bin/env node
/** Run inside the actual host environment. Credentials never appear in output. */
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { TOOLCHAIN_MAX_BYTES, toolchainSchema } from './core/office-toolchain.js';
import { checkOfficeToolchain, readToolchainFile } from './integrations/office-toolchain-check.js';
const options = {
    help: { type: 'boolean', short: 'h' },
    toolchain: { type: 'string' },
    'verify-digests': { type: 'boolean' },
    url: { type: 'string', default: 'http://127.0.0.1:7904/mcp' },
    'token-env': { type: 'string', default: 'MINDPOND_TOKEN' },
    session: { type: 'string' },
    'timeout-ms': { type: 'string', default: '360000' },
    'long-wait': { type: 'boolean', default: false },
} as const;

const usage = `Usage:
  mindpond-office-doctor --toolchain FILE [--verify-digests]
  mindpond-office-doctor [--url URL] [--token-env NAME] [--session LABEL] [--timeout-ms MS] [--long-wait]
  mindpond-office-doctor --help`;

function usageError(message: string) {
    console.error('Error: ' + message + '\n' + usage);
    process.exitCode = 1;
}

function argumentError(error: unknown): string {
    const { code, message } = error as NodeJS.ErrnoException;
    if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
        // Only show recognized flag names. Raw parser errors can contain credentials.
        const option = /^Option '--([a-z-]+)(?: <value>)?'/.exec(message ?? '')?.[1];
        if (option && Object.hasOwn(options, option)) {
            if (options[option as keyof typeof options].type === 'boolean') return '--' + option + ' does not accept a value.';
            return option === 'toolchain' ? '--toolchain requires a manifest path.' : '--' + option + ' requires a value.';
        }
    }
    if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') return 'Unknown option. See --help for supported options.';
    if (code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') return 'Unexpected positional argument. Pass the manifest path with --toolchain FILE.';
    return 'Invalid command-line arguments.';
}

await main();

async function main() {
    let args;
    try {
        args = parseArgs({ options });
    } catch (error) {
        return usageError(argumentError(error));
    }
    const { values } = args;
    if (values.help) {
        console.log(usage + `

Check tools, file access and optional SHA-256 digests on the host running this command.
Toolchain checks use the local environment and require no network or token.

  --toolchain FILE   Read a toolchain JSON manifest.
  --verify-digests   Compare the file digests declared in the manifest.
  --url URL          Office MCP endpoint (default: http://127.0.0.1:7904/mcp).
  --token-env NAME   Read the connection token from this variable (default: MINDPOND_TOKEN).
  --session LABEL    Send the session label configured for the connection.
  --timeout-ms MS    Timeout for each tool call (1000–600000, default: 360000).
  --long-wait        Probe a 5-minute wait on this connection.
  -h, --help         Show this help.

Examples:
  mindpond-office-doctor --toolchain office-toolchain.json
  mindpond-office-doctor --toolchain "./office-toolchain.json" --verify-digests
  mindpond-office-doctor --url http://127.0.0.1:7904/mcp --token-env MINDPOND_TOKEN
  The connection example expects MINDPOND_TOKEN to be set in the host environment.

Exit codes: 0 success, 1 usage or diagnostic error, 2 checks did not pass.`);
        return;
    }
    if (values.toolchain !== undefined) {
        if (!values.toolchain.trim()) return usageError('--toolchain requires a manifest path.');
        await checkToolchain(values.toolchain, Boolean(values['verify-digests']));
        return;
    }
    if (values['verify-digests']) return usageError('--verify-digests requires --toolchain FILE.');
    if (!URL.canParse(values.url)) return usageError('--url requires an absolute HTTP or HTTPS URL.');
    const url = new URL(values.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        return usageError('--url requires an HTTP or HTTPS MCP endpoint without credentials, query or fragment.');
    const timeout = Number(values['timeout-ms']);
    if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 600000)
        return usageError('--timeout-ms must be an integer between 1000 and 600000.');
    const token = process.env[values['token-env']];
    if (!token) return usageError('Set the token environment variable selected by --token-env (default MINDPOND_TOKEN).');
    await checkConnection(url, token, timeout, values.session, values['long-wait']);
}

async function checkToolchain(path: string, verifyDigests: boolean) {
    try {
        const manifest = toolchainSchema.safeParse(await readToolchainFile(path, TOOLCHAIN_MAX_BYTES));
        if (!manifest.success) {
            console.log(JSON.stringify({ ok: false, error: 'Invalid toolchain manifest.',
                issues: manifest.error.issues.map(issue => ({ field: issue.path.join('.'), message: issue.message })) }, null, 2));
            process.exitCode = 1;
            return;
        }
        const report = await checkOfficeToolchain(manifest.data, verifyDigests);
        console.log(JSON.stringify(report, null, 2));
        if (!report.ok) process.exitCode = 2;
    } catch (error) {
        console.log(JSON.stringify({ ok: false, error: 'Cannot read the toolchain JSON.',
            reason: (error as NodeJS.ErrnoException).code ?? 'Use a regular UTF-8 JSON file within 8192 bytes.' }));
        process.exitCode = 1;
    }
}

async function checkConnection(url: URL, token: string, timeout: number, session: string | undefined, longWait: boolean) {
    const headers: Record<string, string> = { Authorization: 'Bearer ' + token };
    if (session)
        headers['X-MindPond-Session'] = session;
    const client = new Client({ name: 'mindpond-office-doctor', version: '1' }), transport = new StreamableHTTPClientTransport(url, { requestInit: { headers } });
    const checks: Record<string, unknown> = { version: 'mindpond.office-doctor.v1', caller: 'This doctor process; native chat timeout must be tested inside that chat.' };
    const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args }, undefined, { timeout, resetTimeoutOnProgress: false });
        const data = JSON.parse((result.content as any[]).find(c => c.type === 'text').text);
        if (result.isError)
            throw Error(data.error?.message ?? 'Host call rejected');
        return data;
    };
    try {
        const started = Date.now();
        await client.connect(transport);
        checks.reachable = true;
        checks.authenticated = true;
        checks.handshakeMs = Date.now() - started;
        const tools = (await client.listTools()).tools;
        checks.tools = ['role_sync', 'office_receive', 'office_message', 'office_wait', 'office_host'].map(name => ({ name, available: tools.some(t => t.name === name) }));
        checks.protocolTasks = client.getServerCapabilities()?.tasks ?? null;
        const identity = await call('role_sync', {});
        checks.identity = identity.identity ?? null;
        if (!identity.identity) {
            checks.probe = 'not_run: approve and correlate this exact host chat first';
            process.exitCode = 2;
        }
        else {
            const before = Date.now();
            const report = await call('office_host', { action: 'probe', client: 'mindpond-office-doctor', toolTimeoutMs: timeout, waitMs: longWait ? 300000 : 100 });
            checks.probe = await call('office_host', { action: 'confirm', probeId: report.probeId, clientRoundTripMs: Date.now() - before });
            checks.longWait = longWait ? 'verified_for_this_doctor_process' : 'not_run';
        }
    }
    catch {
        checks.error = 'Connection, authorization, identity or long-call check failed; inspect host configuration locally. Credentials and server error details are omitted.';
        process.exitCode = 1;
    }
    finally {
        await client.close().catch(() => { });
        console.log(JSON.stringify(checks, null, 2));
    }
}
