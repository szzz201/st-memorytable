/** Redact before truncation, including exact locally configured credentials. */
export function redactSensitiveText(value, secrets = []) {
    let text = String(value ?? '');
    for (const secret of secrets) {
        if (typeof secret === 'string' && secret.trim()) text = text.split(secret.trim()).join('[REDACTED]');
    }
    return text
        .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [REDACTED]')
        .replace(/sk-[A-Za-z0-9._-]{8,}/gi, 'sk-[REDACTED]')
        .replace(/("(?:[\w-]*(?:api[_-]?key|authorization|password|secret|access[_-]?token|base[_-]?url))"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
        .replace(/https?:\/\/[^\s"'<>]+/gi, '[REDACTED_URL]');
}
