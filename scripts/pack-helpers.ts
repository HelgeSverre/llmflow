import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export async function run(
    args: string[],
    cwd: string,
    env: Record<string, string | undefined> = process.env,
): Promise<string> {
    const child = Bun.spawn(args, { cwd, env, stdout: 'pipe', stderr: 'pipe' })
    const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ])
    if (code !== 0) throw new Error(`${args.join(' ')} (${code}): ${stderr}${stdout}`)
    return stdout
}

export async function packTarball(packageRoot: string, destination: string): Promise<string> {
    const tarball = (
        await run(['bun', 'pm', 'pack', '--quiet', '--destination', destination], packageRoot)
    )
        .trim()
        .split('\n')
        .at(-1)!
    return path.isAbsolute(tarball) ? tarball : path.join(destination, path.basename(tarball))
}

export async function listTarball(tarballPath: string, cwd: string): Promise<string[]> {
    return (await run(['tar', '-tzf', tarballPath], cwd))
        .trim()
        .split('\n')
        .map((file) => file.replace(/^package\//, ''))
}

export async function readTarballFile(
    tarballPath: string,
    entryPath: string,
    cwd: string,
): Promise<string> {
    return run(['tar', '-xzOf', tarballPath, entryPath], cwd)
}

export async function installTarball(
    tarballPath: string,
    consumerDir: string,
    manifest = '{"private":true}',
): Promise<void> {
    mkdirSync(consumerDir)
    writeFileSync(path.join(consumerDir, 'package.json'), manifest)
    await run(
        ['npm', 'install', '--ignore-scripts', '--offline', '--no-audit', tarballPath],
        consumerDir,
    )
}
