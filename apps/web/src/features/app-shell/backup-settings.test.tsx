// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import { ar } from "@/i18n/resources/ar";
import { BackupSettings } from "./backup-settings";
import { supportFailureMessage } from "@/lib/error-correlation";
vi.mock("@/lib/error-correlation", async (original) => {
  const actual = await original<typeof import("@/lib/error-correlation")>();
  return { ...actual, supportFailureMessage: vi.fn(actual.supportFailureMessage) };
});
import type { BackupStatus } from "@tuari/contracts";

// ─── Mock the hooks module ─────────────────────────────────────

// Declared via `vi.hoisted` because `vi.mock` factories are hoisted above
// top-level consts and this module is imported at startup (wisdom: testing.md).
const {
  mockUseBackupStatusQuery,
  mockUseSetBackupsRootMutation,
  mockUseConfirmWorkspaceLineageMutation,
  mockPickBackupFolder,
} = vi.hoisted(() => ({
  mockUseBackupStatusQuery: vi.fn(),
  mockUseSetBackupsRootMutation: vi.fn(),
  mockUseConfirmWorkspaceLineageMutation: vi.fn(),
  mockPickBackupFolder: vi.fn(),
}));

vi.mock("./backup-hooks", () => ({
  useBackupStatusQuery: () => mockUseBackupStatusQuery(),
  useSetBackupsRootMutation: () => mockUseSetBackupsRootMutation(),
  useConfirmWorkspaceLineageMutation: () => mockUseConfirmWorkspaceLineageMutation(),
  pickBackupFolder: () => mockPickBackupFolder(),
}));

// Force the desktop runtime so the "Choose folder" control (and its failure
// path) is reachable; jsdom is never a Tauri origin.
vi.mock("@/lib/desktop-auth-session", () => ({
  isDesktopRuntime: () => true,
}));

// ─── Mock useTranslation with real Arabic strings ──────────────

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: unknown, maybeOptions?: Record<string, unknown>) => {
      const options =
        typeof fallbackOrOptions === "object"
          ? (fallbackOrOptions as Record<string, unknown>)
          : maybeOptions;
      const fallback = typeof fallbackOrOptions === "string" ? fallbackOrOptions : undefined;
      let node: unknown = ar.translation;
      for (const part of key.split(".")) {
        if (node === null || typeof node !== "object" || !(part in node)) {
          node = undefined;
          break;
        }
        node = (node as Record<string, unknown>)[part];
      }
      let result = typeof node === "string" ? node : (fallback ?? key);
      if (options) {
        for (const [k, v] of Object.entries(options)) {
          result = result.replace(new RegExp(`\\{\\{${k}\\}\\}`, "g"), String(v));
        }
      }
      return result;
    },
  }),
}));

function renderWithQuery(ui: React.ReactElement) {
  const queryClient = createAppQueryClient();
  const result = render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
  return { ...result, queryClient };
}

const ROOT = "/mnt/usb/tuari-backups";

function createStatus(overrides: Partial<BackupStatus> = {}): BackupStatus {
  return {
    lastSuccessAt: null,
    lastBackupPath: null,
    lastFailure: null,
    backupsRootPath: ROOT,
    retention: { daily: 14, weekly: 8, monthly: 6 },
    lineageStatus: "ready",
    ...overrides,
  };
}

function loaded(status: BackupStatus) {
  mockUseBackupStatusQuery.mockReturnValue({
    isLoading: false,
    isError: false,
    data: status,
  });
}

function mutationResolving(result: unknown) {
  const mutateAsync = vi.fn().mockResolvedValue(result);
  mockUseSetBackupsRootMutation.mockReturnValue({ mutateAsync, isPending: false });
  return mutateAsync;
}

describe("BackupSettings", () => {
  beforeEach(() => {
    mockUseBackupStatusQuery.mockReset();
    mockUseSetBackupsRootMutation.mockReset();
    mockUseConfirmWorkspaceLineageMutation.mockReset();
    mockUseConfirmWorkspaceLineageMutation.mockReturnValue({ mutateAsync: vi.fn(), isPending: false });
    mockPickBackupFolder.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("requires explicit owner intent before backup starts for an existing workspace", async () => {
    loaded(createStatus({ lineageStatus: "confirmation_required" }));
    mutationResolving({ success: true, path: ROOT, persisted: true });
    const confirm = vi.fn().mockResolvedValue({ success: true, lineageStatus: "ready" });
    mockUseConfirmWorkspaceLineageMutation.mockReturnValue({ mutateAsync: confirm, isPending: false });

    renderWithQuery(<BackupSettings />);

    expect(screen.getByText(/لا يستطيع توارتي التمييز تلقائيًا/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "هذه نسخة مستقلة، ابدأ سجلًا جديدًا" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith("independent-copy"));
    expect(screen.getByText("بدأ سجل نسخ احتياطي جديد لهذه المساحة.")).toBeTruthy();
    expect(screen.getByTestId("backup-status").getAttribute("data-state")).toBe("never-run");
  });

  it("renders a loading state", () => {
    mockUseBackupStatusQuery.mockReturnValue({ isLoading: true, isError: false, data: undefined });
    mockUseSetBackupsRootMutation.mockReturnValue({ mutateAsync: vi.fn(), isPending: false });

    renderWithQuery(<BackupSettings />);

    expect(screen.queryByText("جارٍ تحميل حالة النسخ الاحتياطي...")).toBeTruthy();
  });

  it("renders the never-run state with an honest explanation", () => {
    loaded(createStatus());
    mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    const panel = screen.getByTestId("backup-status");
    expect(panel.getAttribute("data-state")).toBe("never-run");
    expect(screen.queryByText("لا توجد نسخة احتياطية بعد")).toBeTruthy();
    // The empty state must not overstate what a backup protects.
    expect(screen.queryByText(/قاعدة البيانات فقط/)).toBeTruthy();
    expect(
      screen.queryByText(/إذا كان هذا المجلد على القرص نفسه/),
    ).toBeTruthy();
    expect(screen.queryByText(/لا تحمي من تعطل القرص/)).toBeTruthy();
  });

  it("renders the last success time and folder path", () => {
    loaded(
      createStatus({
        lastSuccessAt: new Date().toISOString(),
        lastBackupPath: "/mnt/usb/tuari-backups/2026-01-14",
      }),
    );
    mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    const panel = screen.getByTestId("backup-status");
    expect(panel.getAttribute("data-state")).toBe("success");
    expect(screen.queryByText("آخر نسخة احتياطية ناجحة")).toBeTruthy();
    expect(screen.queryByText("/mnt/usb/tuari-backups/2026-01-14")).toBeTruthy();
  });

  it("flags a stale last success as overdue", () => {
    loaded(
      createStatus({
        lastSuccessAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString(),
        lastBackupPath: "/mnt/usb/tuari-backups/2026-01-14",
      }),
    );
    mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    const panel = screen.getByTestId("backup-status");
    expect(panel.getAttribute("data-state")).toBe("overdue");
    expect(screen.queryByText("آخر نسخة احتياطية قديمة")).toBeTruthy();
  });

  it("does not flag a success that is still inside the startup window", () => {
    loaded(
      createStatus({
        lastSuccessAt: new Date(Date.now() - 47 * 60 * 60 * 1000).toISOString(),
        lastBackupPath: "/mnt/usb/tuari-backups/2026-01-14",
      }),
    );
    mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    expect(screen.getByTestId("backup-status").getAttribute("data-state")).toBe(
      "success",
    );
  });

  it("flags overdue once the startup window is clearly missed", () => {
    loaded(
      createStatus({
        lastSuccessAt: new Date(Date.now() - 49 * 60 * 60 * 1000).toISOString(),
        lastBackupPath: "/mnt/usb/tuari-backups/2026-01-14",
      }),
    );
    mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    expect(screen.getByTestId("backup-status").getAttribute("data-state")).toBe(
      "overdue",
    );
  });

  it("renders a recorded failure loudly with its reason", () => {
    loaded(
      createStatus({
        lastFailure: {
          at: "2026-01-15T08:00:00.000Z",
          reason: "EACCES: permission denied",
        },
      }),
    );
    mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    const panel = screen.getByTestId("backup-status");
    expect(panel.getAttribute("data-state")).toBe("failed");
    expect(screen.queryByText("فشلت آخر محاولة نسخ احتياطي")).toBeTruthy();
    expect(screen.queryByText("EACCES: permission denied")).toBeNull();
    expect(screen.getByText(/تعذر إكمال النسخ الاحتياطي أو تنظيف النسخ القديمة/)).toBeTruthy();
    expect(screen.queryByText(/تعذر حفظ مجلد النسخ الاحتياطي/)).toBeNull();
  });

  it("saves a valid path and reports success", async () => {
    loaded(createStatus());
    const mutateAsync = mutationResolving({
      success: true,
      path: "/mnt/usb/other-backups",
      persisted: true,
    });

    renderWithQuery(<BackupSettings />);

    const input = screen.getByDisplayValue(ROOT);
    fireEvent.change(input, { target: { value: "/mnt/usb/other-backups" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسار" }));

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith("/mnt/usb/other-backups");
    });
    expect(screen.queryByText("تم حفظ مجلد النسخ الاحتياطي.")).toBeTruthy();
  });

  it("rejects an invalid path with the message naming the problem", async () => {
    loaded(createStatus());
    const mutateAsync = mutationResolving({
      success: false,
      reason: "not_directory",
      error: "the path is a file, not a folder: /mnt/usb/file.txt",
    });

    renderWithQuery(<BackupSettings />);

    const input = screen.getByDisplayValue(ROOT);
    fireEvent.change(input, { target: { value: "/mnt/usb/file.txt" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسار" }));

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith("/mnt/usb/file.txt");
    });
    expect(
      screen.queryByText("the path is a file, not a folder: /mnt/usb/file.txt"),
    ).toBeNull();
    expect(screen.getByText("المسار المحدد ملف وليس مجلدًا. اختر مجلدًا للنسخ الاحتياطي.")).toBeTruthy();
    expect(screen.queryByText(/TUARI-/)).toBeNull();
    expect(supportFailureMessage).not.toHaveBeenCalled();
  });

  it.each([undefined, "persistence_failed"])("keeps unclassified/persistence failure operational (%s)", async (reason) => {
    loaded(createStatus());
    mutationResolving({ success: false, error: "private config path", reason });
    renderWithQuery(<BackupSettings />);
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسار" }));
    await waitFor(() => expect(screen.getByText(/TUARI-[0-9A-F]{8}/)).toBeTruthy());
    expect(screen.queryByText("private config path")).toBeNull();
    expect(supportFailureMessage).toHaveBeenCalledTimes(1);
  });

  it("does not call the server for an empty path", () => {
    loaded(createStatus());
    const mutateAsync = mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    fireEvent.change(screen.getByDisplayValue(ROOT), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ المسار" }));

    expect(mutateAsync).not.toHaveBeenCalled();
    expect(screen.queryByText("مسار مجلد النسخ الاحتياطي مطلوب.")).toBeTruthy();
  });

  it("states when the choice cannot be persisted", async () => {
    loaded(createStatus());
    mutationResolving({ success: true, path: ROOT, persisted: false });

    renderWithQuery(<BackupSettings />);

    fireEvent.click(screen.getByRole("button", { name: "حفظ المسار" }));

    await waitFor(() => {
      expect(screen.queryByText(/هذه الجلسة فقط/)).toBeTruthy();
    });
  });

  it("does not call a session-only save a permanent save", async () => {
    loaded(createStatus());
    mutationResolving({ success: true, path: ROOT, persisted: false });

    renderWithQuery(<BackupSettings />);

    fireEvent.click(screen.getByRole("button", { name: "حفظ المسار" }));

    await waitFor(() => {
      expect(
        screen.queryByText("تم تطبيق مجلد النسخ الاحتياطي على هذه الجلسة فقط."),
      ).toBeTruthy();
    });
    expect(screen.queryByText("تم حفظ مجلد النسخ الاحتياطي.")).toBeNull();
  });

  it("shows an error when the save request itself fails", async () => {
    loaded(createStatus());
    mockUseSetBackupsRootMutation.mockReturnValue({
      mutateAsync: vi.fn().mockRejectedValue(new Error("network down")),
      isPending: false,
    });

    renderWithQuery(<BackupSettings />);

    fireEvent.click(screen.getByRole("button", { name: "حفظ المسار" }));

    await waitFor(() => {
      expect(screen.queryByText("network down")).toBeNull();
      expect(screen.getByText(/TUARI-[0-9A-F]{8}/)).toBeTruthy();
    });
  });

  it("shows the last successful backup even when the last attempt failed", () => {
    loaded(
      createStatus({
        lastSuccessAt: "2026-01-14T08:00:00.000Z",
        lastBackupPath: "/mnt/usb/tuari-backups/2026-01-13",
        lastFailure: {
          at: "2026-01-15T08:00:00.000Z",
          reason: "could not prune 2025-11-03: EBUSY",
        },
      }),
    );
    mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    const panel = screen.getByTestId("backup-status");
    expect(panel.getAttribute("data-state")).toBe("failed");
    expect(screen.queryByText("فشلت آخر محاولة نسخ احتياطي")).toBeTruthy();
    // A cleanup failure must not hide a snapshot that did succeed.
    expect(screen.queryByText("آخر نسخة احتياطية ناجحة")).toBeTruthy();
    expect(screen.queryByText("/mnt/usb/tuari-backups/2026-01-13")).toBeTruthy();
  });

  it("flags a snapshot timestamp that is in the future", () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    loaded(createStatus({ lastSuccessAt: future, lastBackupPath: ROOT + "/2030-01-01" }));
    mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    expect(screen.queryByText("تاريخ النسخة في المستقبل")).toBeTruthy();
  });

  it("says changing the folder does not move existing snapshots", () => {
    loaded(createStatus());
    mutationResolving({ success: true, path: ROOT, persisted: true });

    renderWithQuery(<BackupSettings />);

    expect(screen.queryByText(/لا ينقل النسخ الموجودة/)).toBeTruthy();
  });

  it("shows an error when the desktop folder picker fails", async () => {
    loaded(createStatus());
    mutationResolving({ success: true, path: ROOT, persisted: true });
    mockPickBackupFolder.mockRejectedValue(new Error("dialog unavailable"));

    renderWithQuery(<BackupSettings />);

    fireEvent.click(screen.getByRole("button", { name: "اختيار مجلد..." }));

    await waitFor(() => {
      expect(screen.queryByText(/تعذر فتح منتقي المجلدات\./)).toBeTruthy();
    });
  });

  it("adopts the server-normalized path after a save", () => {
    let status = createStatus({ backupsRootPath: "/old/root" });
    mockUseBackupStatusQuery.mockImplementation(() => ({
      isLoading: false,
      isError: false,
      data: status,
    }));
    mutationResolving({ success: true, path: "/new/root", persisted: true });

    const { rerender, queryClient } = renderWithQuery(<BackupSettings />);
    expect(screen.getByDisplayValue("/old/root")).toBeTruthy();

    // The mutation invalidates the status, so the refetch returns the
    // normalized root and the field must follow it.
    status = createStatus({ backupsRootPath: "/new/root" });
    rerender(
      <QueryClientProvider client={queryClient}>
        <BackupSettings />
      </QueryClientProvider>,
    );

    return waitFor(() => {
      expect(screen.getByDisplayValue("/new/root")).toBeTruthy();
    });
  });
});
