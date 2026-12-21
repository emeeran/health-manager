import {
  Activity,
  ArrowLeft,
  CalendarPlus,
  FileText,
  Pencil,
  Phone,
  EllipsisVertical,
  ScanLine,
  ShieldCheck,
  Trash2,
  TrendingUp,
  User,
  UserRound,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEscClose } from "../hooks/use-esc-close";
import { useFileDrop } from "../hooks/use-file-drop";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import useSWR from "swr";
import { OverviewTab, ageFrom } from "../components/members/overview-tab";
import { RecordsTab } from "../components/members/records-tab";
import { SafetyTab } from "../components/members/safety-tab";
import { ConditionsTab } from "../components/members/conditions-tab";
import TrendsSection from "../components/vitals/trends-section";
import LabsSection from "../components/labs/labs-section";
import LabTrendsSection from "../components/labs/lab-trends";
import { TabErrorBoundary } from "../components/shared/tab-error-boundary";
import RecordWizard from "../components/records/record-wizard";
import { MemberEditDialog } from "../components/members/member-edit-dialog";
import { type HealthRecord } from "../lib/types/record";
import type { Member } from "../lib/types/member";
import { errorMessage } from "../lib/utils";
import { Modal } from "../components/shared/modal";
import { ScanRecordModal } from "../components/scan/scan-record-modal";
import { useConfirm } from "../components/shared/confirm-dialog";
import { useIsMobile } from "../hooks/use-is-mobile";
import { deleteMember } from "../lib/api/members";
import { cn } from "../lib/utils";

type TabId = "overview" | "records" | "trends" | "safety" | "conditions";

const TABS: { id: TabId; label: string; icon: React.ElementType }[] = [
  { id: "overview", label: "Overview", icon: User },
  { id: "records", label: "Records", icon: FileText },
  { id: "trends", label: "Trends", icon: TrendingUp },
  { id: "safety", label: "Safety", icon: ShieldCheck },
  { id: "conditions", label: "Conditions", icon: Activity },
];

const VALID_TABS = new Set<string>(TABS.map((tab) => tab.id));

export default function MemberDetail() {
  const { memberId = "" } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") ?? "overview";
  const activeTab: TabId = VALID_TABS.has(rawTab)
    ? (rawTab as TabId)
    : "overview";

  function handleTabChange(tab: TabId) {
    setSearchParams(tab === "overview" ? {} : { tab }, { replace: true });
  }

  // New record: the button, or ?new=1 (the phone quick-add sheet).
  const [formOpen, setFormOpen] = useState(
    () => searchParams.get("new") === "1",
  );
  const [editOpen, setEditOpen] = useState(false);
  // Scan: opened by the button, by ?scan=1 (Home's quick action), or by
  // dropping files anywhere on the page (desktop).
  const [scan, setScan] = useState<{ files: File[] } | null>(() =>
    searchParams.get("scan") === "1" ? { files: [] } : null,
  );
  useEffect(() => {
    if (searchParams.get("scan") === null && searchParams.get("new") === null)
      return;
    const next = new URLSearchParams(searchParams);
    next.delete("scan");
    next.delete("new");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  const isMobile = useIsMobile();
  const confirm = useConfirm();

  async function removeMember() {
    if (!member) return;
    const ok = await confirm({
      title: `Remove ${member.name}?`,
      message:
        "This permanently deletes their records, attachments, medicines, labs, appointments and reminders.",
      confirmLabel: "Remove",
    });
    if (!ok) return;
    await deleteMember(member.id);
    void navigate("/members", { replace: true });
  }
  const dragging = useFileDrop(
    (files) => setScan({ files }),
    !scan && !formOpen && !editOpen,
  );
  const {
    data: member,
    error: memberError,
    isLoading: memberLoading,
    mutate: mutateMember,
  } = useSWR<Member>(memberId ? `/members/${memberId}` : null);
  const {
    data: records,
    error: recordsError,
    isLoading: recordsLoading,
  } = useSWR<HealthRecord[]>(memberId ? `/members/${memberId}/records` : null);

  const panels = useMemo(
    () => ({
      overview: (
        <TabErrorBoundary label="Overview">
          <OverviewTab member={member} />
        </TabErrorBoundary>
      ),
      records: (
        <TabErrorBoundary label="Records">
          <RecordsTab
            records={records}
            isLoading={recordsLoading}
            memberId={memberId}
            memberName={member?.name}
          />
        </TabErrorBoundary>
      ),
      trends: (
        <TabErrorBoundary label="Trends">
          <div className="space-y-6">
            <TrendsSection memberId={memberId} />
            <LabTrendsSection memberId={memberId} />
            <LabsSection memberId={memberId} />
          </div>
        </TabErrorBoundary>
      ),
      safety: (
        <TabErrorBoundary label="Safety">
          <SafetyTab memberId={memberId} />
        </TabErrorBoundary>
      ),
      conditions: (
        <TabErrorBoundary label="Conditions">
          <ConditionsTab memberId={memberId} />
        </TabErrorBoundary>
      ),
    }),
    [member, records, recordsLoading, memberId],
  );

  const menuItems: OverflowItem[] = [
    {
      label: "Edit member",
      icon: <Pencil className="size-4" aria-hidden />,
      onSelect: () => setEditOpen(true),
    },
    {
      label: "ICE card",
      icon: <Phone className="size-4" aria-hidden />,
      onSelect: () => navigate(`/members/${memberId}/emergency`),
    },
    {
      label: "Visit summary",
      icon: <FileText className="size-4" aria-hidden />,
      onSelect: () => navigate(`/members/${memberId}/visit-summary`),
    },
    {
      label: "Remove member",
      icon: <Trash2 className="size-4" aria-hidden />,
      onSelect: () => void removeMember(),
      danger: true,
    },
  ];

  const loadError = memberError ?? recordsError;
  if (loadError) {
    return (
      <div className="mx-auto max-w-3xl">
        <p
          role="alert"
          className="mt-4 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          Could not load this member. {errorMessage(loadError, "")}
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-3 md:space-y-6">
      {isMobile ? (
        <MobileMemberHero
          member={member}
          menuItems={menuItems}
          onScan={() => setScan({ files: [] })}
          onNewRecord={() => setFormOpen(true)}
        />
      ) : (
        <>
          <Link
            to="/members"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-4" aria-hidden />
            All members
          </Link>

          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-10 shrink-0 sm:size-11 items-center justify-center rounded-full bg-primary/15 text-lg font-semibold text-primary">
                {(member?.name ?? "…").charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0">
                <h1 className="truncate text-xl font-semibold tracking-tight sm:text-2xl">
                  {memberLoading ? "Loading…" : (member?.name ?? "Member")}
                </h1>
                <div className="mt-0.5 flex items-center gap-2 text-sm text-muted-foreground">
                  {member && (
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium capitalize text-primary">
                      {member.relationship}
                    </span>
                  )}
                  {member?.birth_date && (
                    <span className="flex items-center gap-1 text-xs">
                      <UserRound className="size-3.5" aria-hidden />
                      {member.birth_date}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <OverflowMenu items={menuItems} />
              <button
                type="button"
                onClick={() => setScan({ files: [] })}
                aria-label="Scan record"
                title="Scan a record with the camera, or drop a file on this page"
                className="flex min-h-10 items-center gap-2 rounded-lg border border-primary/40 bg-primary/10 px-3 text-sm font-medium text-primary transition-colors hover:bg-primary/15 sm:px-4"
              >
                <ScanLine className="size-4" aria-hidden />
                <span className="hidden min-[400px]:inline">Scan</span>
              </button>
              <button
                type="button"
                onClick={() => setFormOpen(true)}
                aria-label="New record"
                className="flex min-h-10 items-center gap-2 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 sm:px-4"
              >
                <CalendarPlus className="size-4" aria-hidden />
                <span className="hidden min-[400px]:inline">New record</span>
              </button>
            </div>
          </div>
        </>
      )}

      {/* Tab bar. Phones: sticky icon-over-label segments that all fit. */}
      <div
        role="tablist"
        aria-label="Member sections"
        className={
          isMobile
            ? "sticky top-0 z-20 -mx-3 flex border-b border-border bg-background/95 px-1 backdrop-blur"
            : "flex gap-1 overflow-x-auto border-b border-border"
        }
      >
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`member-tab-${id}`}
            aria-selected={activeTab === id}
            aria-controls={`member-panel-${id}`}
            onClick={() => handleTabChange(id)}
            className={
              (isMobile
                ? "inline-flex min-w-0 flex-1 flex-col items-center gap-0.5 whitespace-nowrap border-b-2 px-0.5 pb-1.5 pt-2 text-[11px] font-medium transition-colors "
                : "inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ") +
              (activeTab === id
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:border-border hover:text-foreground")
            }
          >
            <Icon className={isMobile ? "size-5" : "size-3.5"} aria-hidden />
            {label}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`member-panel-${activeTab}`}
        aria-labelledby={`member-tab-${activeTab}`}
      >
        {panels[activeTab]}
      </div>

      {formOpen && (
        <RecordCreateModal
          memberId={memberId}
          onClose={() => setFormOpen(false)}
          onCreated={(record) => {
            setFormOpen(false);
            void navigate(`/members/${memberId}/records/${record.id}`);
          }}
        />
      )}

      {scan && (
        <ScanRecordModal
          memberId={memberId}
          initialFiles={scan.files}
          onClose={() => setScan(null)}
          onSaved={(record) => {
            setScan(null);
            void navigate(`/members/${memberId}/records/${record.id}`);
          }}
        />
      )}

      {dragging && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-primary/10 p-6 backdrop-blur-[1px]"
        >
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-card px-10 py-8 text-center shadow-lg">
            <ScanLine className="size-8 text-primary" />
            <p className="text-base font-semibold">
              Drop to scan into a new record
            </p>
            <p className="text-sm text-muted-foreground">
              Photos or PDFs · you review everything before it is saved
            </p>
          </div>
        </div>
      )}

      {editOpen && member && (
        <MemberEditDialog
          member={member}
          onClose={() => setEditOpen(false)}
          onSaved={(saved) => {
            void mutateMember(saved, { revalidate: false });
            setEditOpen(false);
          }}
        />
      )}
    </div>
  );
}

/** Phone member header: who they are and the big actions; the name itself
 * is in the top bar. */
function MobileMemberHero({
  member,
  menuItems,
  onScan,
  onNewRecord,
}: {
  member?: Member;
  menuItems: OverflowItem[];
  onScan: () => void;
  onNewRecord: () => void;
}) {
  const age = ageFrom(member?.birth_date ?? null);
  return (
    <div className="space-y-3 rounded-2xl bg-card p-3 shadow-sm ring-1 ring-border/70">
      <div className="flex items-center gap-3">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xl font-semibold text-primary">
          {(member?.name ?? "…").charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1 text-sm">
          <p className="truncate font-medium capitalize">
            {[
              member?.relationship,
              age !== null ? `${age} yrs` : null,
              member?.blood_group,
            ]
              .filter(Boolean)
              .join(" · ") || "…"}
          </p>
          <p className="line-clamp-2 text-xs text-muted-foreground">
            {member?.medical_history || "No medical history added"}
          </p>
        </div>
        <OverflowMenu items={menuItems} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onScan}
          aria-label="Scan record"
          className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary/10 text-sm font-medium text-primary active:bg-primary/20"
        >
          <ScanLine className="size-4" aria-hidden />
          Scan
        </button>
        <button
          type="button"
          onClick={onNewRecord}
          aria-label="New record"
          className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary text-sm font-medium text-primary-foreground active:opacity-90"
        >
          <CalendarPlus className="size-4" aria-hidden />
          New record
        </button>
      </div>
    </div>
  );
}

/** Record creation modal: the guided wizard is the only path. */
function RecordCreateModal({
  memberId,
  onClose,
  onCreated,
}: {
  memberId: string;
  onClose: () => void;
  onCreated: (record: HealthRecord, attachedFiles?: number) => void;
}) {
  return (
    <Modal
      label="New record"
      onClose={onClose}
      align="top"
      // A stray click beside a half-filled wizard must not discard it.
      closeOnBackdrop={false}
      className="w-full max-w-2xl"
    >
      <div className="w-full max-w-2xl space-y-3">
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <RecordWizard memberId={memberId} onCreated={onCreated} />
      </div>
    </Modal>
  );
}

interface OverflowItem {
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
}

/** Secondary actions tucked behind a kebab button, keeping the header to
 * primary action + overflow. */
function OverflowMenu({ items }: { items: OverflowItem[] }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);
  useEscClose(open, close);

  // Menu keyboard model: focus the first item on open, arrows/Home/End move.
  useEffect(() => {
    if (open)
      menuRef.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [open]);

  function onMenuKeyDown(event: React.KeyboardEvent) {
    const menuItems = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [],
    );
    const index = menuItems.indexOf(document.activeElement as HTMLElement);
    const move: Record<string, number> = {
      ArrowDown: (index + 1) % menuItems.length,
      ArrowUp: (index - 1 + menuItems.length) % menuItems.length,
      Home: 0,
      End: menuItems.length - 1,
    };
    if (event.key in move) {
      event.preventDefault();
      menuItems[move[event.key]]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More actions"
        onClick={() => setOpen((value) => !value)}
        className="flex size-10 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <EllipsisVertical className="size-4" aria-hidden />
      </button>
      {open && (
        <>
          {/* Click-away catcher */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setOpen(false)}
            aria-hidden
          />
          <div
            ref={menuRef}
            role="menu"
            aria-label="Member actions"
            onKeyDown={onMenuKeyDown}
            className="absolute right-0 top-full z-50 mt-1 w-44 rounded-lg border border-border bg-card py-1 shadow-lg"
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
                className={cn(
                  "flex min-h-10 w-full items-center gap-2.5 px-3 text-sm transition-colors hover:bg-muted",
                  item.danger && "text-danger hover:bg-danger/10",
                )}
              >
                <span
                  className={item.danger ? undefined : "text-muted-foreground"}
                >
                  {item.icon}
                </span>
                {item.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
