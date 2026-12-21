import {
  Activity,
  ChevronLeft,
  FilePlus2,
  Pill,
  ScanLine,
  UserPlus,
} from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import useSWR from "swr";
import { listMembers } from "../../lib/api/members";
import type { Member } from "../../lib/types/member";
import { BottomSheet } from "./bottom-sheet";

interface Action {
  label: string;
  hint: string;
  icon: typeof Pill;
  /** Where to go; member-scoped actions get the chosen member's id. */
  to: (memberId: string) => string;
  needsMember: boolean;
}

const ACTIONS: Action[] = [
  {
    label: "Scan a record",
    hint: "Photo or PDF of a prescription, lab report or visit note",
    icon: ScanLine,
    to: (id) => `/members/${id}?scan=1`,
    needsMember: true,
  },
  {
    label: "New record",
    hint: "Visit, lab test or eye check-up",
    icon: FilePlus2,
    to: (id) => `/members/${id}?new=1`,
    needsMember: true,
  },
  {
    label: "Log a vital",
    hint: "Blood pressure, sugar, weight…",
    icon: Activity,
    to: (id) => `/members/${id}?tab=trends`,
    needsMember: true,
  },
  {
    label: "Add medicine",
    hint: "To a member's schedule",
    icon: Pill,
    to: (id) => `/medicines?member=${id}&add=1`,
    needsMember: true,
  },
  {
    label: "Add member",
    hint: "Someone new in the family",
    icon: UserPlus,
    to: () => "/members?add=1",
    needsMember: false,
  },
];

/**
 * The tab bar's centre "+": every common add in one place. Member-scoped
 * actions ask whose it is (skipped when there is only one member).
 */
export function QuickAddSheet({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const { data: members } = useSWR<Member[]>("/members", listMembers);
  const [pending, setPending] = useState<Action | null>(null);

  function go(action: Action, memberId = "") {
    onClose();
    void navigate(action.to(memberId));
  }

  function choose(action: Action) {
    if (!action.needsMember) return go(action);
    if (!members || members.length === 0) return go(ACTIONS[4]);
    if (members.length === 1) return go(action, members[0].id);
    setPending(action);
  }

  if (pending) {
    return (
      <BottomSheet title={`${pending.label} for…`} onClose={onClose}>
        <button
          type="button"
          onClick={() => setPending(null)}
          className="-ml-1 mb-2 flex items-center gap-1 text-sm font-medium text-muted-foreground"
        >
          <ChevronLeft className="size-4" aria-hidden />
          Back
        </button>
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          {(members ?? []).map((member) => (
            <li key={member.id}>
              <button
                type="button"
                onClick={() => go(pending, member.id)}
                className="flex min-h-14 w-full items-center gap-3 px-3 text-left active:bg-muted"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">
                  {member.name.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {member.name}
                  </span>
                  <span className="block text-xs capitalize text-muted-foreground">
                    {member.relationship}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </BottomSheet>
    );
  }

  return (
    <BottomSheet title="Add" onClose={onClose}>
      <ul className="space-y-2">
        {ACTIONS.map((action) => (
          <li key={action.label}>
            <button
              type="button"
              onClick={() => choose(action)}
              className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-border px-3 py-2 text-left active:bg-muted"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <action.icon className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">
                  {action.label}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {action.hint}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </BottomSheet>
  );
}
