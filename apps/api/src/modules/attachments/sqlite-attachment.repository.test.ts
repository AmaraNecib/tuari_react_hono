import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";

import { ensureDatabaseSchema } from "../../infrastructure/database/schema";
import { BetterSqlite3Executor } from "../../infrastructure/database/sqlite-executor";
import { createFifoLock, FifoLockBusyError } from "../../infrastructure/database/fifo-lock";
import { SqliteAttachmentRepository } from "./sqlite-attachment.repository";

const GROUP_ID = "50000000-0000-4000-8000-000000000001";
const UPLOAD = {
  invoiceGroupId: GROUP_ID,
  originalName: "legacy invoice.pdf",
  mimeType: "application/pdf",
  byteSize: 8,
  storageKey: "legacy-key",
  relativePath: "invoice/legacy-key.pdf",
};

describe("SqliteAttachmentRepository persisted metadata", () => {
  let db: Database.Database;
  let lock: ReturnType<typeof createFifoLock>;
  let repository: SqliteAttachmentRepository;

  beforeEach(async () => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    await ensureDatabaseSchema(new BetterSqlite3Executor(db));
    lock = createFifoLock();
    repository = new SqliteAttachmentRepository(db, lock);
    db.prepare("INSERT INTO inventory_invoice_group (id, created_at, updated_at) VALUES (?, ?, ?)")
      .run(GROUP_ID, "2026-01-03T12:00:00Z", "2026-01-03T12:00:00Z");
  });

  afterEach(() => db.close());

  it("stores a missing checksum as SQL NULL and rereads it without inventing a hash", () => {
    expect(repository.invoiceGroupExists(GROUP_ID)).toBe(true);
    const created = repository.createAttachment(UPLOAD);
    expect(created).toMatchObject({ ...UPLOAD, sha256: null, downloadUrl: `/api/inventory/attachments/${created.id}` });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.createdAt).toMatch(/\+01:00$/);
    expect(db.prepare("SELECT sha256 FROM inventory_invoice_attachment WHERE id = ?").get(created.id)).toEqual({ sha256: null });
    const fresh = new SqliteAttachmentRepository(db, lock);
    expect(fresh.getAttachmentById(created.id)).toEqual(created);
  });

  it("refuses writes and transaction callbacks during a foreign FIFO flow without leaving metadata", async () => {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const holder = lock.run(async () => { entered(); await gate; });
    await ready;
    try {
      const operation = vi.fn(() => "must not run");
      expect(() => repository.withTransaction(operation)).toThrow(FifoLockBusyError);
      expect(operation).not.toHaveBeenCalled();
      expect(() => repository.createAttachment(UPLOAD)).toThrow(FifoLockBusyError);
      expect(db.prepare("SELECT count(*) AS count FROM inventory_invoice_attachment").get()).toEqual({ count: 0 });
    } finally {
      release();
      await holder;
    }
    const created = await lock.run(async () => repository.withTransaction(() => repository.createAttachment(UPLOAD)));
    expect(repository.getAttachmentById(created.id)).toMatchObject({ ...UPLOAD, sha256: null });
    expect(db.prepare("SELECT count(*) AS count FROM inventory_invoice_attachment").get()).toEqual({ count: 1 });
  });
});
