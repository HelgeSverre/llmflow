import { expect, test } from 'bun:test'
import { sanitizeHeaders, sanitizePath } from './redaction'

test('sanitizeHeaders removes sensitive headers', () => {
    const sanitized = sanitizeHeaders({
        'content-type': 'application/json',
        'x-api-key': 'secret-key',
        authorization: 'Bearer secret',
        'x-goog-api-key': 'google-key',
        'api-key': 'azure-key',
        'x-auth': 'auth-secret',
        'x-auth-token': 'tok-secret',
        'helicone-auth': 'hk-secret',
        'x-custom-header': 'safe',
        author: 'still-safe',
        'x-ratelimit-remaining-tokens': '100',
    })

    expect(sanitized['content-type']).toBe('application/json')
    expect(sanitized['x-custom-header']).toBe('safe')
    expect(sanitized['author']).toBe('still-safe')
    expect(sanitized['x-ratelimit-remaining-tokens']).toBe('100')
    expect(sanitized['x-api-key']).toBe('[REDACTED]')
    expect(sanitized['authorization']).toBe('[REDACTED]')
    expect(sanitized['x-goog-api-key']).toBe('[REDACTED]')
    expect(sanitized['api-key']).toBe('[REDACTED]')
    expect(sanitized['x-auth']).toBe('[REDACTED]')
    expect(sanitized['x-auth-token']).toBe('[REDACTED]')
    expect(sanitized['helicone-auth']).toBe('[REDACTED]')
})

test('sanitizePath redacts camelCase secrets and guards protocol-relative URLs', () => {
    const cleaned = sanitizePath(
        '/v1/chat?accessToken=tok1&authToken=tok2&clientSecret=sec1&userPassword=pw1&appCredential=cred99&key=kval&model=gpt-5&maxTokens=100',
    )
    expect(cleaned).not.toContain('tok1')
    expect(cleaned).not.toContain('tok2')
    expect(cleaned).not.toContain('sec1')
    expect(cleaned).not.toContain('pw1')
    expect(cleaned).not.toContain('cred99')
    expect(cleaned).not.toContain('kval')
    expect(cleaned).toContain('model=gpt-5')
    expect(cleaned).toContain('maxTokens=100')

    expect(sanitizePath('//evil.com/v1?key=secret')).toBe('[INVALID URL]')
    expect(sanitizePath('/\\evil.com/v1?key=secret')).toBe('[INVALID URL]')
    expect(sanitizePath('https://evil.com/v1?key=secret')).toBe('[INVALID URL]')
    expect(sanitizePath(null)).toBeNull()
    expect(sanitizePath(undefined)).toBeUndefined()
})
