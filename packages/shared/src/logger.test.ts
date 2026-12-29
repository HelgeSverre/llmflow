import { expect, spyOn, test } from 'bun:test'
import { log } from './logger'

function capture(method: 'log' | 'warn' | 'error', run: () => void) {
    const lines: string[] = []
    const spy = spyOn(console, method).mockImplementation((line: string) => {
        lines.push(line)
    })
    try {
        run()
    } finally {
        spy.mockRestore()
    }
    return lines
}

test('log.error writes the cause message and stack to stderr', () => {
    const lines = capture('error', () => {
        log.error('Replay failed', new Error('upstream refused'))
        log.error('Plain message')
        log.error('Odd cause', 'string cause')
    })
    expect(lines[0]).toContain('Replay failed: Error: upstream refused')
    expect(lines[0]).toContain('logger.test.ts')
    expect(lines[1]).toEndWith('Plain message')
    expect(lines[2]).toEndWith('Odd cause: string cause')
})

test('info writes to log and warn writes to warn with the [llmflow] prefix', () => {
    const infoLines = capture('log', () => {
        log.info('ready')
    })
    const warnLines = capture('warn', () => {
        log.warn('port busy')
    })
    expect(infoLines[0]).toContain('[llmflow]')
    expect(infoLines[0]).toEndWith('ready')
    expect(warnLines[0]).toContain('[llmflow]')
    expect(warnLines[0]).toEndWith('port busy')
})
