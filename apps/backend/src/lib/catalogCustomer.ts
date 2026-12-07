import type { SqlLike } from '../db';
import type { CatalogOfferPayload } from '../routes/publicCatalog';

// A catalog buyer's Customer, the record a sell order is made out to. The
// public offer links none: its email is whatever the sender typed, so a match
// is shown as a hint, and a manager links or files the customer from
// Leads ▸ Website. A stranger's post never writes or claims a customer.

export type OfferCustomer = { id: string; name: string; created: boolean };

/** The customer on file under this email, whatever its name, notes or tags say now. */
export async function findCatalogCustomer(tx: SqlLike, email: string): Promise<OfferCustomer | null> {
  const [found] = await tx<{ id: string; name: string }[]>`
    SELECT id, name FROM customers WHERE lower(contact_email) = ${email.toLowerCase()}
     ORDER BY active DESC, created_at LIMIT 1`;
  return found ? { ...found, created: false } : null;
}

// A returning email links to the customer already on file; staff curate its
// name, notes and tags. The lock keeps two offers filed at once from making
// the same buyer twice.
export async function fileCatalogCustomer(tx: SqlLike, o: CatalogOfferPayload, ref: string): Promise<OfferCustomer> {
  const email = o.email.toLowerCase();
  await tx`SELECT pg_advisory_xact_lock(hashtext(${'catalog-customer:' + email}))`;
  const found = await findCatalogCustomer(tx, email);
  if (found) return found;
  const [made] = await tx<{ id: string; name: string }[]>`
    INSERT INTO customers (name, contact_name, contact_email, contact_phone, tags, notes)
    VALUES (${o.company ?? o.name}, ${o.name}, ${o.email}, ${o.phone}, ${['New']},
            ${`Sent buyer catalog offer ${ref}.`})
    RETURNING id, name`;
  return { ...made, created: true };
}
