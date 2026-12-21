import type { Database } from 'sqlite';
import { z } from 'zod';
import { recallChannels } from './usage-receipt.js';

export const problems = ['missed','irrelevant','incorrect','outdated','incomplete','bad_link','misapplied'] as const;
export const ratings = ['helpful','neutral', ...problems] as const;
export const gaps = ['not_recalled','not_saved','not_linked'] as const;
export const changes = ['memory','association','curation','retrieval','guidance','upgrade'] as const;
export const checks = ['helped','recurred'] as const;
export const windowDays = z.union([z.literal(7), z.literal(30), z.literal(90)]);
export const buildHash = z.string().regex(/^[0-9a-f]{64}$/);
export const buildFilter = z.union([buildHash, z.literal('all'), z.literal('legacy')]);
const count = z.number().int().nonnegative();
const counters = <T extends readonly string[]>(keys: T) => z.record(z.enum(keys),count);
const outcomes = ['completed','partial','failed','unknown','mixed'] as const;
const signalKinds = ['incorrect','outdated','incomplete','missing_anchor','association'] as const;
const resolutions = ['pending','reviewed','deferred','dismissed'] as const;
const followup = z.strictObject({
  problem:z.enum([...problems,...gaps]), change:z.enum(changes), cases:count.positive(),
  helped:count, recurred:count, sustained:count, relapsed:count, weekHelped:count, weekRecurred:count
}).refine(r=>r.cases<=r.helped+r.recurred && r.sustained<=r.helped && r.relapsed<=r.recurred
  && r.weekHelped<=r.helped && r.weekRecurred<=r.recurred);
const sum = (values: Record<string,number>) => Object.values(values).reduce((a,b)=>a+b,0);

// This contract is also used by the developer's offline reader. No row ID,
// open-ended dictionary, note, query, source, role, host or task text.
const cohort = z.strictObject({
  recalls:count, empty:count, returned:count, continuations:count, builds:count, singleBuild:buildHash.nullable(),
  channels:counters([...recallChannels,'legacy'] as const),
  host:z.strictObject({nonempty:count,assessed:count,withUse:count}),
  withFeedback:count, assessed:count, withUse:count, withLinks:count, linkedAssessed:count, withLinkedUse:count,
  decisions:counters(['used','rejected','unassessed'] as const),
  outcomes:counters(outcomes), signals:counters(signalKinds), review:counters(resolutions),
  ratings:counters(ratings), gaps:counters(gaps), checks:counters(checks), changes:counters(changes),
  followups:z.array(followup).max((problems.length+gaps.length)*changes.length),
}).refine(c => sum(c.channels) === c.recalls && c.empty <= c.recalls && c.continuations <= c.recalls-c.channels.legacy
    && c.builds <= c.recalls-c.channels.legacy && (c.builds === 0) === (c.channels.legacy === c.recalls)
    && (c.singleBuild !== null) === (c.builds === 1 && c.channels.legacy === 0)
    && c.returned >= c.recalls-c.empty && (c.returned === 0) === (c.empty === c.recalls)
    && c.host.nonempty <= Math.min(c.recalls-c.empty,c.recalls-c.channels.legacy-c.channels.workbench)
    && c.host.assessed <= Math.min(c.host.nonempty,c.assessed) && c.host.withUse<=Math.min(c.host.assessed,c.withUse)
    && c.withFeedback <= c.recalls-c.empty && c.assessed <= c.withFeedback && c.withUse <= c.assessed
    && c.withLinks <= c.recalls-c.empty && c.linkedAssessed <= Math.min(c.assessed,c.withLinks)
    && c.withLinkedUse <= Math.min(c.withUse,c.linkedAssessed) && c.withUse <= c.decisions.used && c.assessed-c.withUse <= c.decisions.rejected
    && c.withFeedback-c.assessed <= c.decisions.unassessed && sum(c.decisions) <= c.returned
    && (c.withFeedback === 0) === (sum(c.decisions) === 0) && (c.withUse === 0) === (c.decisions.used === 0)
    && sum(c.outcomes) <= c.withFeedback && sum(c.signals) === sum(c.review)
    && sum(c.ratings)+sum(c.checks) <= c.recalls-c.channels.legacy
    && c.ratings.helpful+c.checks.helped <= c.recalls-c.empty
    && new Set(c.followups.map(r=>r.problem+'/'+r.change)).size===c.followups.length
    && c.followups.reduce((n,r)=>n+r.helped,0)===c.checks.helped
    && c.followups.reduce((n,r)=>n+r.recurred,0)===c.checks.recurred);
export const usageReportSchema = z.strictObject({
  format:z.literal('mindpond.usage.v1'), utcDate:z.iso.date(), days:windowDays, build:buildFilter,
  current:cohort, previous:cohort
}).refine(report=>[report.current,report.previous].every(c=>!c.recalls || report.build==='all' ||
  (report.build==='legacy' ? c.channels.legacy===c.recalls : c.singleBuild===report.build)));
export type UsageReport = z.infer<typeof usageReportSchema>;
export const DAY = 86_400_000;

// Window membership is the original delivery time, even for late reports.
// Human changes are counted at intervention time, in the build doing the work.
async function summarize(db:Database, from:number, until:number, build:string) {
  const args = [from,until,...(build==='all'||build==='legacy'?[]:[build])];
  const filter = build==='all'?'':build==='legacy'?' AND c.seq IS NULL':' AND c.build_id=?';
  const scope = `FROM memory_recalls r LEFT JOIN memory_usage_items c ON c.recall_id=r.id
    WHERE r.created_at>=? AND r.created_at<?${filter}`;
  const base = await db.get<{recalls:number; withLinks:number; empty:number; returned:number; continuations:number; builds:number;
    singleBuild:string|null; workbench:number; hostNonEmpty:number; brief:number; search:number; api:number; conversation:number; legacy:number}>(`
    SELECT COUNT(*) recalls, COUNT(*) FILTER (WHERE json_array_length(r.result_ids)=0) empty,
      COUNT(*) FILTER (WHERE c.channel<>'workbench' AND json_array_length(r.result_ids)>0) hostNonEmpty,
      COUNT(*) FILTER (WHERE COALESCE(c.has_links,EXISTS(
        SELECT 1 FROM json_each(r.result_ids) j WHERE CASE WHEN j.type='object' THEN j.value->>'depth'>0 END))) withLinks,
      COALESCE(SUM(json_array_length(r.result_ids)),0) returned, COALESCE(SUM(c.continuation),0) continuations,
      COUNT(DISTINCT c.build_id) builds, CASE WHEN COUNT(DISTINCT c.build_id)=1 AND COUNT(c.seq)=COUNT(*)
        THEN MIN(c.build_id) END singleBuild, COUNT(*) FILTER (WHERE c.seq IS NULL) legacy,
      ${recallChannels.map(v=>`COUNT(*) FILTER (WHERE c.channel='${v}') ${v}`).join(', ')}
    ${scope}`,args);
  const {brief,search,conversation,api,workbench,legacy,hostNonEmpty,...totals}=base!;
  const selected = `WITH selected AS (SELECT r.id,c.channel ${scope}) `;
  // Count each decision once, regardless of how many reports or suggestions
  // were attached. A positive depth describes a route, not a causal benefit.
  const feedback = await db.get<{hostAssessed:number;hostWithUse:number;withFeedback:number;assessed:number;withUse:number;linkedAssessed:number;withLinkedUse:number;
    used:number; rejected:number; unassessed:number}>(selected+`
    , decisions AS MATERIALIZED (
      SELECT f.recall_id,f.disposition,s.channel, f.disposition<>'unassessed' AND EXISTS(
        SELECT 1 FROM memory_recalls r,json_each(r.result_ids) j WHERE r.id=f.recall_id
        AND CASE WHEN j.type='object' THEN j.value->>'id'=f.memory_id AND j.value->>'depth'>0 END) linked
      FROM selected s JOIN memory_recall_feedback f ON f.recall_id=s.id
    )
    SELECT COUNT(DISTINCT recall_id) withFeedback,
      COUNT(DISTINCT recall_id) FILTER (WHERE channel<>'workbench' AND disposition<>'unassessed') hostAssessed,
      COUNT(DISTINCT recall_id) FILTER (WHERE channel<>'workbench' AND disposition='used') hostWithUse,
      COUNT(DISTINCT recall_id) FILTER (WHERE disposition<>'unassessed') assessed,
      COUNT(DISTINCT recall_id) FILTER (WHERE disposition='used') withUse,
      COUNT(DISTINCT recall_id) FILTER (WHERE linked) linkedAssessed,
      COUNT(DISTINCT recall_id) FILTER (WHERE disposition='used' AND linked) withLinkedUse,
      COUNT(*) FILTER (WHERE disposition='used') used, COUNT(*) FILTER (WHERE disposition='rejected') rejected,
      COUNT(*) FILTER (WHERE disposition='unassessed') unassessed
    FROM decisions`,args);
  const {used,rejected,unassessed,hostAssessed,hostWithUse,...coverage}=feedback!;
  const group = async (sql:string, params=args) => db.all<{k:string;n:number}[]>(sql,params);
  const tally = <T extends readonly string[]>(keys:T, rows:{k:string;n:number}[]) =>
    Object.fromEntries(keys.map(k=>[k,rows.find(row=>row.k===k)?.n??0])) as Record<T[number],number>;
  const result = await group(selected+`
    SELECT result k, COUNT(*) n FROM (
      SELECT CASE WHEN COUNT(DISTINCT p.payload->>'outcome')>1 THEN 'mixed' ELSE MIN(p.payload->>'outcome') END result
      FROM selected s JOIN memory_use_reports p ON p.recall_id=s.id GROUP BY p.recall_id
    ) GROUP BY result`);
  const review = await group(selected+`
    SELECT i.status k, COUNT(*) n FROM selected s JOIN memory_use_reports p ON p.recall_id=s.id
    JOIN memory_improvement_signals i ON i.report_id=p.id GROUP BY i.status`);
  // Each issue observation and co-use pair generates one review signal.
  // Never classify or export free text from reasons or context.
  const signals = await group(selected+`
    SELECT k, COUNT(*) n FROM (
      SELECT j.value->>'issue' k FROM selected s JOIN memory_use_reports p ON p.recall_id=s.id,
        json_each(p.payload,'$.observations') j WHERE j.value->>'issue' IS NOT NULL
      UNION ALL
      SELECT 'association' FROM selected s JOIN memory_use_reports p ON p.recall_id=s.id
        JOIN memory_improvement_signals i ON i.report_id=p.id WHERE i.kind='review_association'
    ) GROUP BY k`);
  const human = await group(selected+`
    SELECT e.value k, COUNT(*) n FROM selected s JOIN memory_usage_events e ON e.item_id=s.id GROUP BY e.value`);
  const interventions = build==='legacy'?[]:await group(`
    SELECT value k, COUNT(*) n FROM memory_usage_events WHERE action IN ('change','gap') AND created_at>=? AND created_at<?
      ${build==='all'?'':'AND build_id=?'} GROUP BY value`);
  // Tie checks to the latest applied intervention on that case. Use the
  // later receipt time, never the day a person went back to rate an old use.
  const followups=await db.all<z.infer<typeof followup>[]>(selected+`
    SELECT initial.value problem, fix.value AS change, COUNT(DISTINCT e.root_id) cases,
      COUNT(*) FILTER (WHERE e.value='helped') helped,
      COUNT(*) FILTER (WHERE e.value='recurred') recurred,
      COUNT(*) FILTER (WHERE e.value='helped' AND prev.value='helped') sustained,
      COUNT(*) FILTER (WHERE e.value='recurred' AND prev.value='helped') relapsed,
      COUNT(*) FILTER (WHERE e.value='helped' AND r.created_at-fix.created_at>=${7*DAY}) weekHelped,
      COUNT(*) FILTER (WHERE e.value='recurred' AND r.created_at-fix.created_at>=${7*DAY}) weekRecurred
    FROM selected s JOIN memory_usage_events e ON e.item_id=s.id
      JOIN memory_recalls r ON r.id=s.id
      JOIN memory_usage_events initial ON initial.root_id=e.root_id AND initial.previous=0
      JOIN memory_usage_events prev ON prev.id=e.previous
      JOIN memory_usage_events fix ON fix.id=(SELECT MAX(m.id) FROM memory_usage_events m
        WHERE m.root_id=e.root_id AND m.action='change' AND m.id<e.id)
    WHERE e.action='verify' GROUP BY initial.value,fix.value ORDER BY initial.value,fix.value`,args);
  return {...totals,followups,gaps:tally(gaps,interventions),channels:{brief,search,conversation,api,workbench,legacy},...coverage,
    host:{nonempty:hostNonEmpty,assessed:hostAssessed,withUse:hostWithUse},decisions:{used,rejected,unassessed},
    outcomes:tally(outcomes,result),signals:tally(signalKinds,signals),review:tally(resolutions,review),
    ratings:tally(ratings,human),checks:tally(checks,human),changes:tally(changes,interventions)};
}

export async function usageReport(db:Database,now:number,days:UsageReport['days'],build:UsageReport['build']) {
  const until = now+1, from=until-days*DAY;
  const current = await summarize(db,from,until,build);
  const previous = await summarize(db,from-days*DAY,from,build);
  return usageReportSchema.parse({format:'mindpond.usage.v1',utcDate:new Date(now).toISOString().slice(0,10),
    days,build,current,previous});
}
