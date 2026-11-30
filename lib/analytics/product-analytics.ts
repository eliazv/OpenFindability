import { z } from "zod";

// BigQuery REST encodes integer counts as decimal strings. Accept only safe,
// nonnegative integers; reject arbitrary values, unknown keys and raw events.
const count = z.union([z.number(), z.string().regex(/^\d{1,15}$/).transform(Number)])
  .pipe(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER));
const cohortSize = count.refine(n => n >= 5, "Cohort below privacy threshold");
const platform = z.enum(["ANDROID", "IOS"]);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
});
const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);
const origin = z.enum(["direct","landing_pricing","business_pricing","sidebar_upgrade","sidebar_usage","home_pro_crown","home_screen_sync_banner","account_menu","settings_plan_card","settings_plan_card_pro","settings_data_transfer_limit","sync_limit","add_edit_scadenza_web_attachment_warning","add_edit_scadenza_attachment_limit","team_attachment_requires_pro","custom_field_limit","label_limit","team_locked_upgrade","teams_screen_limit","team_members_limit","calendar_sync","calendar_import","detail_attachment_sync","email_digest_daily","email_digest","other"]);
const segments = {
  platform: ["all"],
  app_version: ["other"],
  account_state: ["local","signed_in","account","anonymous","cloud","other"],
  reminder_bucket: ["0","1-5","6-20","21+","21-50","51+","other"],
  quota_model: ["active_v2","legacy_total","unknown"],
  quota_state: ["below_limit","near_limit","at_limit","unknown_or_legacy"],
  active_cloud_bucket: ["0","1-5","6-19","20-30","31+","unknown_or_legacy"],
  source: origin.options,
  plan: ["monthly","annual","lifetime","other"],
} as const;
const dimension = z.enum(["platform","app_version","account_state","reminder_bucket","quota_model","quota_state","active_cloud_bucket","source","plan"]);
const safeCheckoutSegment = (row: {dimension: keyof typeof segments; segment: string}) =>
  (segments[row.dimension] as readonly string[]).includes(row.segment) ||
  (row.dimension === "app_version" && /^[0-9.]{1,32}$/.test(row.segment));

const completionSources = ["card_button", "swipe", "detail", "desktop_row", "bulk_action", "notification", "other"] as const;
const completionActions = ["completed", "reactivated", "undone", "other"] as const;
const signals = {
  feature_limit_reached: ["team_locked","labels","team_attachments","team_members","cloud_sync","custom_fields","import","export","import_export","calendar","email_digest","other"],
  purchase_failed: ["offer_unavailable","entitlement_not_active","auth_required","checkout_not_opened","checkout_error","other"],
  checkout_stage: ["store_requested","web_entry","web_requested","web_launched","sign_in_not_completed","other"],
  notification_permission_result: ["all"], notification_opened: ["all"],
  notification_schedule_missing: ["all"], notification_budget_exceeded: ["all"],
  scadenza_created: ["all"], scadenza_completed: ["all"], data_imported: ["all"],
  deadline_completion_action: completionSources.flatMap(source => completionActions.map(action => `${source}:${action}`)),
  data_exported: ["all"], template_used: ["all"], team_created: ["all"],
  team_invite_completed: ["all"], calendar_feed_link_copied: ["all"],
  calendar_feed_webcal_opened: ["all"], email_digest_enabled: ["all"],
  email_reminder_test_sent: ["all"], api_key_generated: ["all"], next_template_suggestion: ["all"],
} as const;
const signalName = z.enum(Object.keys(signals) as [keyof typeof signals, ...(keyof typeof signals)[]]);

const syncLimit = z.strictObject({
  platform, users_sheet: cohortSize, users_choose_pro: count, users_choose_video: count,
  users_dismiss: count, users_paywall_from_pro: count, users_cta_from_paywall: count,
  users_trial_after_cta: count, users_client_purchase_after_cta: count,
}).refine(r => [r.users_choose_pro,r.users_choose_video,r.users_dismiss].every(n=>n<=r.users_sheet)
  && r.users_paywall_from_pro<=r.users_choose_pro && r.users_cta_from_paywall<=r.users_paywall_from_pro
  && r.users_trial_after_cta<=r.users_cta_from_paywall && r.users_client_purchase_after_cta<=r.users_cta_from_paywall);
const paywall = z.strictObject({
  platform, origin, users_paywall: cohortSize, users_cta_after_view: count,
  users_trial_after_cta: count, users_client_purchase_after_cta: count,
}).refine(r=>r.users_cta_after_view<=r.users_paywall && r.users_trial_after_cta<=r.users_cta_after_view
  && r.users_client_purchase_after_cta<=r.users_cta_after_view);
const activation = z.strictObject({platform, activated_users:cohortSize, returned_1_to_7_days:count})
  .refine(r=>r.returned_1_to_7_days<=r.activated_users);
const extended = z.strictObject({platform,activated_users:cohortSize,returned_d1_7:count,returned_d8_30:count,returned_d31_60:count,returned_d61_90:count})
  .refine(r=>[r.returned_d1_7,r.returned_d8_30,r.returned_d31_60,r.returned_d61_90].every(n=>n<=r.activated_users));
const checkout = z.strictObject({
  platform,dimension,segment:z.string().max(64),users_cta:cohortSize,users_store_requested:count,
  users_trial:count,users_client_purchase:count,users_cancelled:count,users_failed:count,users_no_outcome:count,
}).refine(safeCheckoutSegment).refine(r=>r.users_store_requested<=r.users_cta &&
  r.users_trial+r.users_client_purchase+r.users_cancelled+r.users_failed+r.users_no_outcome===r.users_cta);
const trial = z.strictObject({
  platform, observed_trials:cohortSize, users_created:count,users_completed:count,users_template:count,
  users_notification:count,users_imported:count,users_exported:count,users_calendar_link:count,
  users_team_created:count,users_team_joined:count,users_email_digest:count,users_custom_fields:count,users_api_key:count,
}).refine(r=>Object.entries(r).filter(([k])=>k.startsWith("users_")).every(([,v])=>Number(v)<=r.observed_trials));
const onboarding = z.strictObject({platform,first_opens:cohortSize,onboarding_completed:count,first_deadline:count,milestone_3:count})
  .refine(r=>r.onboarding_completed<=r.first_opens&&r.first_deadline<=r.first_opens&&r.milestone_3<=r.first_deadline);
const productSignal = z.strictObject({platform,event_name:signalName,segment:z.string().max(64),users:cohortSize,events:count})
  .refine(r=>(signals[r.event_name] as readonly string[]).includes(r.segment)&&r.events>=r.users);

function unique<T>(rows:T[], key:(row:T)=>string) {
  return new Set(rows.map(key)).size===rows.length;
}

export const productSnapshotSchema = z.strictObject({
  schemaVersion:z.literal(1), project:slug,source:z.literal("ga4_bigquery_native"),
  snapshotDate:day,timezone:z.literal("Europe/Rome"),
  coverage:z.strictObject({
    days:count.refine(n=>n>=28&&n<=35),expected:z.literal(35),
    extendedDays:count.refine(n=>n<=118).nullable(),extendedExpected:z.literal(118),
  }),
  cohorts:z.strictObject({
    sync_limit:z.array(syncLimit).max(2),
    paywall:z.array(paywall).max(80),
    activation_d7:z.array(activation).max(2),
    checkout:z.array(checkout).max(500),
    trial_usage:z.array(trial).max(2),
    onboarding:z.array(onboarding).max(2),
    product_signals:z.array(productSignal).max(200),
    activation_d90:z.array(extended).max(2).optional(),
  }),
}).refine(r=>(r.cohorts.activation_d90!==undefined)===(r.coverage.extendedDays===118))
  .refine(r=>unique(r.cohorts.sync_limit,x=>x.platform)&&unique(r.cohorts.paywall,x=>x.platform+":"+x.origin)&&
    unique(r.cohorts.activation_d7,x=>x.platform)&&unique(r.cohorts.checkout,x=>[x.platform,x.dimension,x.segment].join(":"))&&
    unique(r.cohorts.trial_usage,x=>x.platform)&&unique(r.cohorts.onboarding,x=>x.platform)&&
    unique(r.cohorts.product_signals,x=>[x.platform,x.event_name,x.segment].join(":"))&&
    unique(r.cohorts.activation_d90??[],x=>x.platform));

export type ProductSnapshot = z.infer<typeof productSnapshotSchema>;

/** Missing/suppressed action rows are unknown, never zero. Counts are events,
 * not distinct people or matched completion/undo pairs. */
export function completionSourceSummary(snapshot: ProductSnapshot) {
  const rows = new Map<string, {
    platform: "ANDROID" | "IOS"; source: string;
    completed: number | null; reactivated: number | null; undone: number | null;
  }>();
  for (const signal of snapshot.cohorts.product_signals) {
    if (signal.event_name !== "deadline_completion_action") continue;
    const [source, action] = signal.segment.split(":");
    if (action === "other") continue;
    const key = signal.platform + ":" + source;
    const row = rows.get(key) ?? {
      platform: signal.platform, source, completed: null, reactivated: null, undone: null,
    };
    row[action as "completed" | "reactivated" | "undone"] = signal.events;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) =>
    a.platform.localeCompare(b.platform) || a.source.localeCompare(b.source)
  ).map(row => ({ ...row, undoRatio: row.completed !== null && row.undone !== null
    ? fraction(row.undone, row.completed) : null }));
}
export const productSnapshotDateSchema = day;
export const productSlugSchema = slug;

export function parseProductSnapshot(input:unknown, expectedProject?:string):ProductSnapshot {
  const parsed=productSnapshotSchema.safeParse(input);
  // Do not echo arbitrary input or potential identifiers in error messages.
  if(!parsed.success) throw new Error("Invalid product analytics snapshot (schema, privacy or count contract).");
  if(expectedProject&&parsed.data.project!==expectedProject) throw new Error("Snapshot belongs to another project.");
  return parsed.data;
}

export function fraction(numerator:number, denominator:number):number|null {
  return denominator>0 ? numerator/denominator : null;
}

function offset(date:string, days:number):string {
  const d=new Date(date+"T00:00:00Z");
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}

export function productWindows(snapshot:ProductSnapshot) {
  const d=snapshot.snapshotDate;
  return {cohortStart:offset(d,-35),cohortEnd:offset(d,-8),observationEnd:offset(d,-1),
    signalsStart:offset(d,-28),extendedStart:offset(d,-118),extendedEnd:offset(d,-91)};
}

export function latestProductSnapshot(snapshots:ProductSnapshot[], selected?:string) {
  const sorted=[...snapshots].sort((a,b)=>b.snapshotDate.localeCompare(a.snapshotDate));
  return selected ? sorted.find(x=>x.snapshotDate===selected)??null : sorted[0]??null;
}
