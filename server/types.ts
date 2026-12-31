export const TASK_STATUSES = [
  'New', 'Pending', 'In Progress', 'Waiting for Vendor', 'Waiting for Internal Team',
  'Blocked', 'Completed', 'Overdue', 'Cancelled',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
/** "Overdue" is worked out from the deadline, so it is never stored. */
export const STORED_STATUSES = TASK_STATUSES.filter((s) => s !== 'Overdue');

export const TASK_KINDS = ['request', 'commitment', 'approval', 'blocker', 'task'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const ITEM_TYPES = [
  'request', 'commitment', 'approval_needed', 'approval_granted', 'question',
  'blocker', 'decision', 'requirement', 'status_update', 'completion',
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const MILESTONE_STATUSES = ['Not started', 'In progress', 'Waiting', 'Blocked', 'Done'] as const;

/** One thing found in one message. Both the AI reader and the rule reader produce these. */
export interface ExtractedItem {
  messageId: number;
  type: ItemType;
  title: string;
  detail: string;
  /** Must appear word for word in the message, or the item is thrown away. */
  quote: string;
  owner: string | null;
  blockedPerson: string | null;
  vendor: string | null;
  project: string | null;
  /** The words used for the deadline ("by Friday"). Code turns them into a date. */
  deadlinePhrase: string | null;
  priority: Priority;
  confidence: number;
  relatedTaskId: number | null;
}

export interface Message {
  id: number; conversation_id: number; external_id: string; sender: string;
  sender_email: string | null; is_me: number; body: string; sent_at: string;
  partial: number; processed_by: string | null; attempts: number;
}
export interface Conversation {
  id: number; connector: string; external_id: string; name: string; is_group: number;
  vendor_id: number | null; project_id: number | null; url: string | null;
}
export interface Task {
  id: number; title: string; description: string; kind: TaskKind; status: TaskStatus;
  priority: Priority; project_id: number | null; vendor_id: number | null;
  owner: string | null; blocked_person: string | null; deadline: string | null;
  next_follow_up: string | null; confidence: number | null; created_by: string;
  external_ref: string | null; external_url: string | null; external_state: string | null;
  waiting_since: string; created_at: string; updated_at: string; completed_at: string | null;
}
export interface Vendor {
  id: number; name: string; aliases: string; contact_name: string | null; email: string | null;
  phone: string | null; website: string | null; notes: string; follow_up_days: number | null;
}
export interface TaskView extends Task {
  displayStatus: TaskStatus; project: string | null; vendor: string | null;
  waitingDays: number; daysToDeadline: number | null; sourceCount: number;
  dependsOn: { id: number; title: string; done: boolean }[];
}
