// Secrets the ERP pushes for the tracker's own calls to other services.
// Like llm_keys: write-only from outside, and no route or log line returns one.

import type {Sql} from './db.ts';

export const SECRET_NAMES = ['redditapis_key'] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

export function isSecretName(value: string): value is SecretName {
  return (SECRET_NAMES as readonly string[]).includes(value);
}

export async function readSecret(sql: Sql, name: SecretName): Promise<string | null> {
  const [row] = await sql<Array<{value: string}>>`
    SELECT value FROM service_secrets WHERE name = ${name}`;
  return row?.value ?? null;
}

export async function writeSecret(sql: Sql, name: SecretName, value: string): Promise<void> {
  await sql`
    INSERT INTO service_secrets (name, value, updated_at) VALUES (${name}, ${value}, NOW())
    ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
}

export async function removeSecret(sql: Sql, name: SecretName): Promise<void> {
  await sql`DELETE FROM service_secrets WHERE name = ${name}`;
}

/** What GET /api/secrets shows: enough to recognise a secret, never the secret. */
export async function secretSummary(
  sql: Sql,
): Promise<Array<{name: SecretName; configured: boolean; last4: string | null}>> {
  const rows = await sql<Array<{name: string; value: string}>>`SELECT name, value FROM service_secrets`;
  const stored = new Map(rows.map((r) => [r.name, r.value]));
  return SECRET_NAMES.map((name) => ({
    name,
    configured: stored.has(name),
    last4: stored.get(name)?.slice(-4) ?? null,
  }));
}
