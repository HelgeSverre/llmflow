import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
const root = path.resolve(import.meta.dir, '../../..')

test.skipIf(!Bun.which('just'))(
    'every justfile recipe parses and clean honors an isolated DB_PATH',
    async () => {
        const directory = mkdtempSync(path.join(tmpdir(), 'llmflow-recipes-'))
        try {
            const list = Bun.spawn(['just', '--summary'], {
                cwd: root,
                stdout: 'pipe',
                stderr: 'pipe',
            })
            const recipes = (await new Response(list.stdout).text()).trim().split(/\s+/)
            expect(await list.exited).toBe(0)
            const results = await Promise.all(
                recipes.map(async (recipe) => {
                    const child = Bun.spawn(['just', '--dry-run', recipe], {
                        cwd: root,
                        stdout: 'pipe',
                        stderr: 'pipe',
                    })
                    const [errors, code] = await Promise.all([
                        new Response(child.stderr).text(),
                        child.exited,
                    ])
                    return {
                        recipe,
                        code,
                        errors: errors.startsWith('error:') ? errors : '',
                    }
                }),
            )
            for (const result of results) expect(result).toMatchObject({ code: 0, errors: '' })
            mkdirSync(path.join(directory, 'node_modules'))
            const database = path.join(directory, 'isolated.db')
            for (const suffix of ['', '-wal', '-shm']) writeFileSync(database + suffix, 'fixture')
            const keep = path.join(directory, 'keep.db')
            writeFileSync(keep, 'unrelated database')
            const clean = Bun.spawn(
                [
                    'just',
                    '--justfile',
                    path.join(root, 'justfile'),
                    '--working-directory',
                    directory,
                    'clean',
                ],
                {
                    env: { ...process.env, DB_PATH: database },
                    stdout: 'pipe',
                    stderr: 'pipe',
                },
            )
            expect(await clean.exited).toBe(0)
            for (const suffix of ['', '-wal', '-shm'])
                expect(existsSync(database + suffix)).toBe(false)
            expect(existsSync(path.join(directory, 'node_modules'))).toBe(false)
            expect(readFileSync(keep, 'utf8')).toBe('unrelated database')
        } finally {
            rmSync(directory, { recursive: true, force: true })
        }
    },
)

test('Docker launcher retries only host-port collisions and reports published endpoints', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'llmflow-docker-test-'))
    const calls = path.join(directory, 'calls.jsonl')
    try {
        writeFileSync(
            path.join(directory, 'docker'),
            `#!/bin/sh
printf '%s\\t%s\\t%s\\n' "$*" "$DASHBOARD_PORT" "$PROXY_PORT" >> "$MOCK_CALLS"
case " $* " in
    *" up "*)
        if [ "$MOCK_FAILURE" = "daemon" ]; then
            echo "Cannot connect to Docker daemon" >&2
            exit 1
        fi
        if [ "$DASHBOARD_PORT" != "0" ]; then
            echo "Bind failed: port is already allocated" >&2
            exit 1
        fi
        ;;
    *" port "*)
        case "$*" in
            *" 1337") printf '0.0.0.0:49100\\n[::]:49100\\n' ;;
            *) printf '[::]:49101\\n0.0.0.0:49101\\n' ;;
        esac
        ;;
esac
`,
            { mode: 0o755 },
        )
        async function run(failure: string) {
            writeFileSync(calls, '')
            const child = Bun.spawn([process.execPath, 'scripts/docker-dev.ts'], {
                cwd: root,
                env: {
                    ...process.env,
                    PATH: `${directory}:${process.env.PATH}`,
                    MOCK_CALLS: calls,
                    MOCK_FAILURE: failure,
                    DASHBOARD_PORT: '3000',
                    PROXY_PORT: '8080',
                },
                stdout: 'pipe',
                stderr: 'pipe',
            })
            const [output, errors, code] = await Promise.all([
                new Response(child.stdout).text(),
                new Response(child.stderr).text(),
                child.exited,
            ])
            return {
                code,
                output,
                errors,
                calls: readFileSync(calls, 'utf8')
                    .trim()
                    .split('\n')
                    .filter(Boolean)
                    .map((line) => {
                        const [argsText = '', dashboard = '', proxy = ''] = line.split('\t')
                        return { args: argsText.split(' '), dashboard, proxy }
                    }),
            }
        }
        const success = await run('collision')
        expect(success.code).toBe(0)
        expect(success.calls.filter((call) => call.args.includes('up'))).toHaveLength(2)
        expect(success.calls[1]).toMatchObject({ dashboard: '0', proxy: '0' })
        expect(success.output).toContain('http://127.0.0.1:49100')
        expect(success.output).toContain('http://127.0.0.1:49101')
        expect(success.output).not.toContain('[::]')
        const failure = await run('daemon')
        expect(failure.code).toBe(1)
        expect(failure.calls).toHaveLength(1)
        expect(failure.errors).toContain('Cannot connect to Docker daemon')
    } finally {
        rmSync(directory, { recursive: true, force: true })
    }
}, 15000)
