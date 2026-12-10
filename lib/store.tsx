"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, ReactNode } from "react";
import type { RealtimePostgresChangesPayload } from "@supabase/supabase-js";
import { createClient } from "./supabase/client";
import { parseAreaCsv } from "./parseAreaCsv";
import { parseBusinessTagCsv } from "./parseBusinessTagCsv";
import { computeSlotAges, isStalePastPull } from "./inactiveListings";
import { computeBlastSweep, sampleForApproval, splitIntoBatches } from "./blasting";
import { attachSeats, fetchAllSeatRows } from "./assignments";
import { attachParttime, seatTeamFor } from "./membership";
import { formatTimestamp, mapActivity, mapArea, mapCustomer, mapCustomerAssignment, mapProfile, mapStage } from "./mappers";
import {
  Activity,
  ActivityType,
  Area,
  AssignmentEvent,
  BlastClaimRequest,
  BlastClaimRequestStatus,
  BlastItem,
  BlastItemStatus,
  BlastRequest,
  BlastRequestStatus,
  BusinessTagCategory,
  BusinessTagIndustry,
  BusinessTagType,
  Customer,
  CustomerAssignment, ParttimeTeam,
  CustomerChangeLogEntry,
  CustomerDeleteRequest,
  CustomerDeleteRequestStatus,
  CsvBusinessTagPreview,
  CsvPreview,
  DealClosure,
  FieldRequirement,
  FirsttimeBranchType,
  Language,
  LeadSource,
  PoolStatus,
  PropertyType,
  Purpose,
  Race,
  RemovalReason,
  RemovalRequest,
  RemovalRequestStatus,
  Role,
  SalesTarget,
  Stage,
  StageEvent,
  SubArea,
  TargetRace,
  TargetType,
  Task,
  Team,
  User,
} from "./types";

// ponytail: falls back to A-Z until the sort_order migration is run in Supabase.
async function selectOrdered(table: string) {
  const supabase = createClient();
  const res = await supabase.from(table).select("*").order("sort_order").order("name");
  return res.error ? await supabase.from(table).select("*").order("name") : res;
}

export type ReorderTable =
  | "areas"
  | "sub_areas"
  | "business_tag_industries"
  | "business_tag_categories"
  | "business_tag_types"
  | "lead_sources"
  | "property_types"
  | "purposes"
  | "languages"
  | "firsttime_branch_types"
  | "races"
  | "target_races"
  | "target_types"
  | "removal_reasons";

// Puts the rows named in ids (a subset, e.g. one category's types) into that order,
// in the slots they already occupy; every other row stays put.
export function applyOrder<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const wanted = new Set(ids);
  let i = 0;
  return rows.map((r) => (wanted.has(r.id) ? byId.get(ids[i++])! : r));
}

function mapTeam(row: { id: string; name: string; manager_id: string | null; auto_assign_enabled?: boolean; auto_assign_resumed_at?: string }): Team {
  return { id: row.id, name: row.name, managerId: row.manager_id, autoAssignEnabled: row.auto_assign_enabled ?? false, autoAssignResumedAt: row.auto_assign_resumed_at ?? "1970-01-01T00:00:00Z" };
}

function mapParttimeTeam(row: { user_id: string; team_id: string }): ParttimeTeam {
  return { userId: row.user_id, teamId: row.team_id };
}

function mapSubArea(row: { id: string; area_id: string; name: string }): SubArea {
  return { id: row.id, areaId: row.area_id, name: row.name };
}

function mapBusinessTagIndustry(row: { id: string; name: string }): BusinessTagIndustry {
  return { id: row.id, name: row.name };
}

function mapBusinessTagCategory(row: { id: string; industry_id: string; name: string }): BusinessTagCategory {
  return { id: row.id, industryId: row.industry_id, name: row.name };
}

function mapBusinessTagType(row: { id: string; category_id: string; name: string }): BusinessTagType {
  return { id: row.id, categoryId: row.category_id, name: row.name };
}

function mapFieldRequirement(row: { field_key: string; required: boolean }): FieldRequirement {
  return { fieldKey: row.field_key, required: row.required };
}

function mapLeadSource(row: { id: string; name: string }): LeadSource {
  return { id: row.id, name: row.name };
}

function mapPropertyType(row: { id: string; name: string }): PropertyType {
  return { id: row.id, name: row.name };
}

function mapPurpose(row: { id: string; name: string }): Purpose {
  return { id: row.id, name: row.name };
}

function mapLanguage(row: { id: string; name: string }): Language {
  return { id: row.id, name: row.name };
}

function mapFirsttimeBranchType(row: { id: string; name: string }): FirsttimeBranchType {
  return { id: row.id, name: row.name };
}

function mapRace(row: { id: string; name: string }): Race {
  return { id: row.id, name: row.name };
}

function mapTargetRace(row: { id: string; name: string }): TargetRace {
  return { id: row.id, name: row.name };
}

function mapTargetType(row: { id: string; name: string }): TargetType {
  return { id: row.id, name: row.name };
}

function mapRemovalReason(row: { id: string; name: string }): RemovalReason {
  return { id: row.id, name: row.name };
}

function assigneeSlots(c: Customer): string[] {
  return c.assignments.map((s) => s.userId);
}

export interface CustomerProfileInput {
  sourceId: string | null;
  areaId: string | null;
  subAreaId: string | null;
  propertyTypeId: string | null;
  purposeId: string | null;
  businessIndustryId: string | null;
  businessCategoryId: string | null;
  businessTypeId: string | null;
  raceId: string | null;
  languageId: string | null;
  businessName: string;
  firsttimeBranchId: string | null;
  targetRaceId: string | null;
  targetTypeId: string | null;
  budgetMin: number | null;
  budgetMax: number | null;
  optionalPhone: string;
  remark: string;
}

const emptyCustomerProfile: CustomerProfileInput = {
  sourceId: null,
  areaId: null,
  subAreaId: null,
  propertyTypeId: null,
  purposeId: null,
  businessIndustryId: null,
  businessCategoryId: null,
  businessTypeId: null,
  raceId: null,
  languageId: null,
  businessName: "",
  firsttimeBranchId: null,
  targetRaceId: null,
  targetTypeId: null,
  budgetMin: null,
  budgetMax: null,
  optionalPhone: "",
  remark: "",
};

// changed_by_name is a permanent text snapshot taken when the row was
// written (see logProfileFieldChange/logAssignmentRemoval) -- reading it
// directly instead of joining changed_by against the live users list means
// Change History keeps showing a real name even after that account is
// later deleted (changed_by goes null, changed_by_name doesn't).
function mapChangeLog(row: {
  id: string;
  customer_id: string;
  field_key: string;
  old_value: string | null;
  new_value: string | null;
  changed_by: string | null;
  changed_by_name: string;
  created_at: string;
}): CustomerChangeLogEntry {
  return {
    id: row.id,
    customerId: row.customer_id,
    fieldKey: row.field_key,
    oldValue: row.old_value,
    newValue: row.new_value,
    changedByName: row.changed_by_name,
    changedByUserId: row.changed_by,
    time: formatTimestamp(row.created_at),
    createdAt: row.created_at,
  };
}

function mapDealClosure(row: {
  id: string;
  customer_id: string;
  user_id: string | null;
  slot: number;
  stage_id: string;
  amount: number;
  created_at: string;
}): DealClosure {
  return {
    id: row.id,
    customerId: row.customer_id,
    userId: row.user_id,
    slot: row.slot as 1 | 2 | 3,
    stageId: row.stage_id,
    amount: row.amount,
    createdAt: row.created_at,
  };
}

function mapAssignmentEvent(row: { id: string; customer_id: string; user_id: string | null; slot: number; created_at: string }): AssignmentEvent {
  return { id: row.id, customerId: row.customer_id, userId: row.user_id, slot: row.slot as 1 | 2 | 3, createdAt: row.created_at };
}

function mapStageEvent(row: { id: string; customer_id: string; user_id: string | null; slot: number; stage_id: string; created_at: string }): StageEvent {
  return { id: row.id, customerId: row.customer_id, userId: row.user_id, slot: row.slot as 1 | 2 | 3, stageId: row.stage_id, createdAt: row.created_at };
}

function mapSalesTarget(row: {
  id: string;
  user_id: string;
  year_month: string;
  amount: number;
  set_by: string | null;
  created_at: string;
  updated_at: string;
}): SalesTarget {
  return {
    id: row.id,
    userId: row.user_id,
    yearMonth: row.year_month,
    amount: row.amount,
    setBy: row.set_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRemovalRequest(row: {
  id: string;
  customer_id: string;
  slot: number;
  requested_by: string;
  reason_id: string;
  note: string | null;
  status: string;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
}): RemovalRequest {
  return {
    id: row.id,
    customerId: row.customer_id,
    slot: row.slot as 1 | 2 | 3,
    requestedBy: row.requested_by,
    reasonId: row.reason_id,
    note: row.note,
    status: row.status as RemovalRequestStatus,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
  };
}

function mapCustomerDeleteRequest(row: {
  id: string;
  customer_id: string | null;
  customer_name: string;
  business_name: string | null;
  requested_by: string | null;
  status: string;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
}): CustomerDeleteRequest {
  return {
    id: row.id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    businessName: row.business_name,
    requestedBy: row.requested_by,
    status: row.status as CustomerDeleteRequestStatus,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
  };
}

function mapBlastRequest(row: {
  id: string;
  requested_by: string;
  salesperson_id: string | null;
  business_name_keyword: string | null;
  area_id: string | null;
  sub_area_id: string | null;
  business_industry_id: string | null;
  business_category_id: string | null;
  business_type_id: string | null;
  created_from: string | null;
  created_to: string | null;
  status: string;
  approved_total: number | null;
  locked_expiry_days: number | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
}): BlastRequest {
  return {
    id: row.id,
    requestedBy: row.requested_by,
    salespersonId: row.salesperson_id,
    businessNameKeyword: row.business_name_keyword,
    areaId: row.area_id,
    subAreaId: row.sub_area_id,
    businessIndustryId: row.business_industry_id,
    businessCategoryId: row.business_category_id,
    businessTypeId: row.business_type_id,
    createdFrom: row.created_from,
    createdTo: row.created_to,
    status: row.status as BlastRequestStatus,
    approvedTotal: row.approved_total,
    lockedExpiryDays: row.locked_expiry_days,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
  };
}

function mapBlastItem(row: {
  id: string;
  blast_request_id: string;
  customer_id: string;
  batch_index: number;
  unlocked_at: string | null;
  status: string;
  remark: string | null;
  done_at: string | null;
  created_at: string;
}): BlastItem {
  return {
    id: row.id,
    blastRequestId: row.blast_request_id,
    customerId: row.customer_id,
    batchIndex: row.batch_index,
    unlockedAt: row.unlocked_at,
    status: row.status as BlastItemStatus,
    remark: row.remark,
    doneAt: row.done_at,
    createdAt: row.created_at,
  };
}

function mapBlastClaimRequest(row: {
  id: string;
  requested_by: string;
  customer_ids: string[];
  status: string;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
}): BlastClaimRequest {
  return {
    id: row.id,
    requestedBy: row.requested_by,
    customerIds: row.customer_ids,
    status: row.status as BlastClaimRequestStatus,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
  };
}

function mapTask(row: { id: string; customer_id: string; user_id: string; title: string; due: string | null; done: boolean }): Task {
  return { id: row.id, customerId: row.customer_id, userId: row.user_id, title: row.title, due: row.due ?? "No due date", done: row.done };
}

// One Realtime channel (see the effect in StoreProvider) drives every
// table-backed array in the store through this single reducer, reusing
// the mapXxx row-mappers already defined above -- no per-table bespoke
// insert/update/delete code. keyOf defaults to `id` for every table
// except mandatory_field_settings (keyed by fieldKey).
type RealtimeTableEntry = {
  table: string;
  setState: (fn: (prev: any[]) => any[]) => void;
  mapRow: (row: any) => any;
  keyOf: (item: any) => string;
};

function applyRealtimeChange(entry: RealtimeTableEntry, payload: RealtimePostgresChangesPayload<Record<string, any>>) {
  if (payload.eventType === "DELETE") {
    const deadKey = entry.keyOf(entry.mapRow(payload.old));
    entry.setState((prev) => prev.filter((x) => entry.keyOf(x) !== deadKey));
    return;
  }
  const mapped = entry.mapRow(payload.new);
  entry.setState((prev) => {
    const i = prev.findIndex((x) => entry.keyOf(x) === entry.keyOf(mapped));
    if (i === -1) return [...prev, mapped];
    const copy = [...prev];
    copy[i] = mapped;
    return copy;
  });
}

interface LoginResult {
  ok: boolean;
  error?: string;
}

interface Store {
  users: User[];
  teams: Team[];
  areas: Area[];
  subAreas: SubArea[];
  businessTagIndustries: BusinessTagIndustry[];
  businessTagCategories: BusinessTagCategory[];
  businessTagTypes: BusinessTagType[];
  leadSources: LeadSource[];
  propertyTypes: PropertyType[];
  purposes: Purpose[];
  languages: Language[];
  firsttimeBranchTypes: FirsttimeBranchType[];
  races: Race[];
  targetRaces: TargetRace[];
  targetTypes: TargetType[];
  fieldRequirements: FieldRequirement[];
  stages: Stage[];
  customers: Customer[];
  activities: Activity[];
  changeLog: CustomerChangeLogEntry[];
  dealClosures: DealClosure[];
  salesTargets: SalesTarget[];
  assignmentEvents: AssignmentEvent[];
  stageEvents: StageEvent[];
  removalReasons: RemovalReason[];
  removalRequests: RemovalRequest[];
  customerDeleteRequests: CustomerDeleteRequest[];
  blastRequests: BlastRequest[];
  blastItems: BlastItem[];
  blastClaimRequests: BlastClaimRequest[];
  tasks: Task[];
  currentUser: User | null;
  initialized: boolean;

  login: (email: string, password: string) => Promise<LoginResult>;
  logout: () => void;

  visibleCustomers: Customer[];

  addUser: (input: { name: string; email: string; phone: string; ic: string | null; role: User["role"]; teamId: string | null; activePoolLimit: number | null; inactivePoolLimit: number | null; password?: string }) => Promise<{ tempPassword?: string; error?: string }>;
  updateUser: (id: string, input: { name: string; email: string; phone: string; ic: string | null; role: User["role"]; teamId: string | null; activePoolLimit: number | null; inactivePoolLimit: number | null; active: boolean }) => Promise<{ ok?: boolean; error?: string }>;
  updateUserRole: (id: string, role: Role) => void;
  updateUserTeam: (id: string, teamId: string | null) => void;
  setParttimeTeam: (userId: string, teamId: string, on: boolean) => void;
  updateUserPoolLimit: (id: string, pool: PoolStatus, limit: number | null) => void;
  updateUserAutoAssign: (id: string, enabled: boolean) => void;
  deleteUser: (id: string) => Promise<{ ok: boolean; error?: string }>;
  resetUserPassword: (id: string, password?: string) => Promise<{ tempPassword?: string; error?: string }>;

  addTeam: (name: string, managerId: string | null) => void;
  updateTeam: (id: string, name: string, managerId: string | null) => void;
  deleteTeam: (id: string) => { ok: boolean; error?: string };

  addArea: (name: string) => void;
  updateArea: (id: string, name: string) => void;
  updateTeamAutoAssign: (id: string, enabled: boolean) => void;
  deleteArea: (id: string) => void;
  addSubArea: (areaId: string, name: string) => void;
  updateSubArea: (id: string, name: string) => void;
  deleteSubArea: (id: string) => void;
  previewAreaCsv: (csvText: string) => CsvPreview;
  confirmAreaCsvImport: (preview: CsvPreview) => Promise<{ ok: boolean; areasCreated: number; subAreasCreated: number; error?: string }>;

  addBusinessTagIndustry: (name: string) => void;
  updateBusinessTagIndustry: (id: string, name: string) => void;
  deleteBusinessTagIndustry: (id: string) => void;
  addBusinessTagCategory: (industryId: string, name: string) => void;
  updateBusinessTagCategory: (id: string, name: string) => void;
  deleteBusinessTagCategory: (id: string) => void;
  addBusinessTagType: (categoryId: string, name: string) => void;
  updateBusinessTagType: (id: string, name: string) => void;
  deleteBusinessTagType: (id: string) => void;

  addLeadSource: (name: string) => void;
  updateLeadSource: (id: string, name: string) => void;
  deleteLeadSource: (id: string) => void;
  addPropertyType: (name: string) => void;
  updatePropertyType: (id: string, name: string) => void;
  deletePropertyType: (id: string) => void;
  addPurpose: (name: string) => void;
  updatePurpose: (id: string, name: string) => void;
  deletePurpose: (id: string) => void;
  addLanguage: (name: string) => void;
  updateLanguage: (id: string, name: string) => void;
  deleteLanguage: (id: string) => void;
  addFirsttimeBranchType: (name: string) => void;
  updateFirsttimeBranchType: (id: string, name: string) => void;
  deleteFirsttimeBranchType: (id: string) => void;
  addRace: (name: string) => void;
  updateRace: (id: string, name: string) => void;
  deleteRace: (id: string) => void;
  addTargetRace: (name: string) => void;
  updateTargetRace: (id: string, name: string) => void;
  deleteTargetRace: (id: string) => void;
  addTargetType: (name: string) => void;
  updateTargetType: (id: string, name: string) => void;
  deleteTargetType: (id: string) => void;
  addRemovalReason: (name: string) => void;
  updateRemovalReason: (id: string, name: string) => void;
  deleteRemovalReason: (id: string) => void;
  updateFieldRequirement: (fieldKey: string, required: boolean) => void;

  previewBusinessTagCsv: (csvText: string) => CsvBusinessTagPreview;
  confirmBusinessTagCsvImport: (
    preview: CsvBusinessTagPreview
  ) => Promise<{ ok: boolean; industriesCreated: number; categoriesCreated: number; typesCreated: number; error?: string }>;

  addStage: (name: string, isDefault: boolean) => void;
  renameStage: (id: string, name: string) => void;
  moveStage: (id: string, direction: -1 | 1) => void;
  reorderList: (table: ReorderTable, ids: string[]) => void;
  deleteStage: (id: string) => { ok: boolean; error?: string };
  updateStageRequiresAmount: (id: string, requiresAmount: boolean) => void;
  updateStageExcludeFromAutoAssign: (id: string, excluded: boolean) => void;
  upsertSalesTarget: (userId: string, yearMonth: string, amount: number) => void;

  addCustomer: (input: { name: string; email: string; phone: string; assignedToUserId?: string | null; assignedToUserId2?: string | null; assignedToUserId3?: string | null } & Partial<CustomerProfileInput>) => Promise<{ ok: boolean; error?: string; customerId?: string }>;
  reassignCustomer: (customerId: string, teamId: string, slot: 1 | 2 | 3, userId: string | null) => { ok: boolean; error?: string };
  logAssignmentRemoval: (customerId: string, slot: 1 | 2 | 3, removedUserName: string, note?: string) => void;
  deleteAssigneeActivities: (customerId: string, userId: string) => Promise<void>;
  togglePool: (customerId: string, userId: string, pool: PoolStatus) => { ok: boolean; error?: string };
  deleteCustomer: (customerId: string) => void;
  updateCustomerProfile: (customerId: string, patch: Partial<Omit<CustomerProfileInput, "remark">>) => void;
  updateCustomerIdentity: (customerId: string, patch: { name?: string; phone?: string }) => void;
  updateCustomerRemark: (customerId: string, remark: string) => void;

  addActivity: (customerId: string, type: ActivityType, content: string, followUp: string) => void;
  updateActivity: (activityId: string, content: string) => void;
  logActivityAndStage: (customerId: string, slot: 1 | 2 | 3, stageId: string, type: ActivityType, content: string, followUp: string, closedAmount?: number) => void;
  requestClientRemoval: (customerId: string, slot: 1 | 2 | 3, reasonId: string, note: string) => { ok: boolean; error?: string };
  resolveClientRemoval: (requestId: string, approve: boolean) => void;
  requestCustomerDelete: (customerId: string) => { ok: boolean; error?: string };
  rejectCustomerDeleteRequest: (requestId: string) => void;
  submitBlastRequests: (rows: { salespersonId: string; businessNameKeyword: string; areaId: string | null; subAreaId: string | null; businessIndustryId: string | null; businessCategoryId: string | null; businessTypeId: string | null; createdFrom: string | null; createdTo: string | null }[]) => void;
  resolveBlastRequest: (requestId: string, decision: { approve: true; approvedTotal: number; lockedExpiryDays: number } | { approve: false }) => void;
  markBlastItemDone: (itemId: string, remark: string) => void;
  dismissBlastItem: (itemId: string) => void;
  requestBlastClaim: (customerIds: string[]) => void;
  resolveBlastClaim: (requestId: string, approve: boolean) => void;
  addTask: (customerId: string, title: string, due: string) => void;
  toggleTaskDone: (taskId: string) => void;

  updateProfileName: (name: string) => void;
  updatePassword: (current: string, next: string) => Promise<{ ok: boolean; error?: string }>;
}

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [rawUsers, setUsers] = useState<User[]>([]);
  const [parttimeTeams, setParttimeTeams] = useState<ParttimeTeam[]>([]);
  const users = useMemo(() => attachParttime(rawUsers, parttimeTeams), [rawUsers, parttimeTeams]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [areas, setAreas] = useState<Area[]>([]);
  const [subAreas, setSubAreas] = useState<SubArea[]>([]);
  const [businessTagIndustries, setBusinessTagIndustries] = useState<BusinessTagIndustry[]>([]);
  const [businessTagCategories, setBusinessTagCategories] = useState<BusinessTagCategory[]>([]);
  const [businessTagTypes, setBusinessTagTypes] = useState<BusinessTagType[]>([]);
  const [leadSources, setLeadSources] = useState<LeadSource[]>([]);
  const [propertyTypes, setPropertyTypes] = useState<PropertyType[]>([]);
  const [purposes, setPurposes] = useState<Purpose[]>([]);
  const [languages, setLanguages] = useState<Language[]>([]);
  const [firsttimeBranchTypes, setFirsttimeBranchTypes] = useState<FirsttimeBranchType[]>([]);
  const [races, setRaces] = useState<Race[]>([]);
  const [targetRaces, setTargetRaces] = useState<TargetRace[]>([]);
  const [targetTypes, setTargetTypes] = useState<TargetType[]>([]);
  const [fieldRequirements, setFieldRequirements] = useState<FieldRequirement[]>([]);
  const [stages, setStages] = useState<Stage[]>([]);
  const [rawCustomers, setCustomers] = useState<Customer[]>([]);
  const [customerAssignments, setCustomerAssignments] = useState<CustomerAssignment[]>([]);
  // Customers as the rest of the app sees them: the raw rows plus each
  // customer's seats from customer_assignments (see lib/assignments.ts).
  const customers = useMemo(() => attachSeats(rawCustomers, customerAssignments), [rawCustomers, customerAssignments]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [changeLog, setChangeLog] = useState<CustomerChangeLogEntry[]>([]);
  const [dealClosures, setDealClosures] = useState<DealClosure[]>([]);
  const [salesTargets, setSalesTargets] = useState<SalesTarget[]>([]);
  const [assignmentEvents, setAssignmentEvents] = useState<AssignmentEvent[]>([]);
  const [stageEvents, setStageEvents] = useState<StageEvent[]>([]);
  const [removalReasons, setRemovalReasons] = useState<RemovalReason[]>([]);
  const [removalRequests, setRemovalRequests] = useState<RemovalRequest[]>([]);
  const [customerDeleteRequests, setCustomerDeleteRequests] = useState<CustomerDeleteRequest[]>([]);
  const [blastRequests, setBlastRequests] = useState<BlastRequest[]>([]);
  const [blastItems, setBlastItems] = useState<BlastItem[]>([]);
  const [blastClaimRequests, setBlastClaimRequests] = useState<BlastClaimRequest[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);

  // mapActivity/mapChangeLog need a live users lookup for the author's
  // name; the realtime effect below sets its channel up once per login,
  // so its callbacks read this ref (not the `users` state variable
  // directly) to always see the latest users array.
  const usersRef = useRef(users);
  useEffect(() => {
    usersRef.current = users;
  }, [users]);

  // Set by login() (a fresh login) or adopted from the DB on auto-restore
  // (an existing session continuing, e.g. reload/new tab -- never
  // overwritten there). The session-guard effect below compares this
  // against the value Realtime reports for this account's profiles row;
  // a mismatch means a *different* login overwrote it, i.e. this session
  // just got signed out elsewhere.
  const mySessionTokenRef = useRef<string | null>(null);

  async function loadUsers(): Promise<User[]> {
    const supabase = createClient();
    const { data } = await supabase.from("profiles").select("*").order("name");
    const mapped = (data ?? []).map(mapProfile);
    setUsers(mapped);
    return mapped;
  }

  async function loadTeams(): Promise<Team[]> {
    const supabase = createClient();
    const { data } = await supabase.from("teams").select("*").order("name");
    const mapped = (data ?? []).map(mapTeam);
    setTeams(mapped);
    return mapped;
  }

  async function loadParttimeTeams() {
    const { data } = await createClient().from("parttime_teams").select("*");
    setParttimeTeams((data ?? []).map(mapParttimeTeam));
  }

  async function loadAreas(): Promise<Area[]> {
    const { data } = await selectOrdered("areas");
    const mapped = (data ?? []).map(mapArea);
    setAreas(mapped);
    return mapped;
  }

  async function loadSubAreas(): Promise<SubArea[]> {
    const { data } = await selectOrdered("sub_areas");
    const mapped = (data ?? []).map(mapSubArea);
    setSubAreas(mapped);
    return mapped;
  }

  async function loadBusinessTagIndustries(): Promise<BusinessTagIndustry[]> {
    const { data } = await selectOrdered("business_tag_industries");
    const mapped = (data ?? []).map(mapBusinessTagIndustry);
    setBusinessTagIndustries(mapped);
    return mapped;
  }

  async function loadBusinessTagCategories(): Promise<BusinessTagCategory[]> {
    const { data } = await selectOrdered("business_tag_categories");
    const mapped = (data ?? []).map(mapBusinessTagCategory);
    setBusinessTagCategories(mapped);
    return mapped;
  }

  async function loadBusinessTagTypes(): Promise<BusinessTagType[]> {
    const { data } = await selectOrdered("business_tag_types");
    const mapped = (data ?? []).map(mapBusinessTagType);
    setBusinessTagTypes(mapped);
    return mapped;
  }

  async function loadLeadSources(): Promise<LeadSource[]> {
    const { data } = await selectOrdered("lead_sources");
    const mapped = (data ?? []).map(mapLeadSource);
    setLeadSources(mapped);
    return mapped;
  }

  async function loadPropertyTypes(): Promise<PropertyType[]> {
    const { data } = await selectOrdered("property_types");
    const mapped = (data ?? []).map(mapPropertyType);
    setPropertyTypes(mapped);
    return mapped;
  }

  async function loadPurposes(): Promise<Purpose[]> {
    const { data } = await selectOrdered("purposes");
    const mapped = (data ?? []).map(mapPurpose);
    setPurposes(mapped);
    return mapped;
  }

  async function loadLanguages(): Promise<Language[]> {
    const { data } = await selectOrdered("languages");
    const mapped = (data ?? []).map(mapLanguage);
    setLanguages(mapped);
    return mapped;
  }

  async function loadFirsttimeBranchTypes(): Promise<FirsttimeBranchType[]> {
    const { data } = await selectOrdered("firsttime_branch_types");
    const mapped = (data ?? []).map(mapFirsttimeBranchType);
    setFirsttimeBranchTypes(mapped);
    return mapped;
  }

  async function loadRaces(): Promise<Race[]> {
    const { data } = await selectOrdered("races");
    const mapped = (data ?? []).map(mapRace);
    setRaces(mapped);
    return mapped;
  }

  async function loadTargetRaces(): Promise<TargetRace[]> {
    const { data } = await selectOrdered("target_races");
    const mapped = (data ?? []).map(mapTargetRace);
    setTargetRaces(mapped);
    return mapped;
  }

  async function loadTargetTypes(): Promise<TargetType[]> {
    const { data } = await selectOrdered("target_types");
    const mapped = (data ?? []).map(mapTargetType);
    setTargetTypes(mapped);
    return mapped;
  }

  async function loadRemovalReasons(): Promise<RemovalReason[]> {
    const { data } = await selectOrdered("removal_reasons");
    const mapped = (data ?? []).map(mapRemovalReason);
    setRemovalReasons(mapped);
    return mapped;
  }

  async function loadFieldRequirements(): Promise<FieldRequirement[]> {
    const supabase = createClient();
    const { data } = await supabase.from("mandatory_field_settings").select("*");
    const mapped = (data ?? []).map(mapFieldRequirement);
    setFieldRequirements(mapped);
    return mapped;
  }

  async function loadStages(): Promise<Stage[]> {
    const supabase = createClient();
    const { data } = await supabase.from("pipeline_stages").select("*").order("order");
    const mapped = (data ?? []).map(mapStage);
    setStages(mapped);
    return mapped;
  }

  async function loadCustomers(): Promise<Customer[]> {
    const supabase = createClient();
    const { data } = await supabase.from("customers").select("*").order("name");
    const mapped = (data ?? []).map(mapCustomer);
    setCustomers(mapped);
    return mapped;
  }

  async function loadActivities(usersList: User[]): Promise<Activity[]> {
    const supabase = createClient();
    const { data } = await supabase.from("activities").select("*").order("created_at", { ascending: false });
    const usersById = new Map(usersList.map((u) => [u.id, u]));
    const mapped = (data ?? []).map((row) => mapActivity(row, usersById));
    setActivities(mapped);
    return mapped;
  }

  async function loadChangeLog(): Promise<CustomerChangeLogEntry[]> {
    const supabase = createClient();
    const { data } = await supabase.from("customer_change_log").select("*").order("created_at", { ascending: false });
    const mapped = (data ?? []).map(mapChangeLog);
    setChangeLog(mapped);
    return mapped;
  }

  async function loadCustomerAssignments(): Promise<CustomerAssignment[]> {
    const supabase = createClient();
    const { rows } = await fetchAllSeatRows(supabase);
    const mapped = rows.map((r) => mapCustomerAssignment(r as Parameters<typeof mapCustomerAssignment>[0]));
    setCustomerAssignments(mapped);
    return mapped;
  }

  async function loadDealClosures(): Promise<DealClosure[]> {
    const supabase = createClient();
    const { data } = await supabase.from("deal_closures").select("*").order("created_at", { ascending: false });
    const mapped = (data ?? []).map(mapDealClosure);
    setDealClosures(mapped);
    return mapped;
  }

  async function loadSalesTargets(): Promise<SalesTarget[]> {
    const supabase = createClient();
    const { data } = await supabase.from("sales_targets").select("*").order("year_month", { ascending: false });
    const mapped = (data ?? []).map(mapSalesTarget);
    setSalesTargets(mapped);
    return mapped;
  }

  async function loadAssignmentEvents(): Promise<AssignmentEvent[]> {
    const supabase = createClient();
    const { data } = await supabase.from("assignment_events").select("*").order("created_at", { ascending: false });
    const mapped = (data ?? []).map(mapAssignmentEvent);
    setAssignmentEvents(mapped);
    return mapped;
  }

  // Table only exists once the stage_events migration has been run
  // manually (see schema.sql) — a missing table just leaves this empty
  // rather than breaking the rest of the load.
  async function loadStageEvents(): Promise<StageEvent[]> {
    const supabase = createClient();
    const { data } = await supabase.from("stage_events").select("*").order("created_at", { ascending: false });
    const mapped = (data ?? []).map(mapStageEvent);
    setStageEvents(mapped);
    return mapped;
  }

  async function loadRemovalRequests(): Promise<RemovalRequest[]> {
    const supabase = createClient();
    const { data } = await supabase.from("removal_requests").select("*").order("created_at", { ascending: false });
    const mapped = (data ?? []).map(mapRemovalRequest);
    setRemovalRequests(mapped);
    return mapped;
  }

  async function loadCustomerDeleteRequests(): Promise<CustomerDeleteRequest[]> {
    const supabase = createClient();
    const { data } = await supabase.from("customer_delete_requests").select("*").order("created_at", { ascending: false });
    const mapped = (data ?? []).map(mapCustomerDeleteRequest);
    setCustomerDeleteRequests(mapped);
    return mapped;
  }

  async function loadBlastRequests(): Promise<BlastRequest[]> {
    const supabase = createClient();
    const { data } = await supabase.from("blast_requests").select("*").order("created_at", { ascending: false });
    const mapped = (data ?? []).map(mapBlastRequest);
    setBlastRequests(mapped);
    return mapped;
  }

  async function loadBlastItems(): Promise<BlastItem[]> {
    const supabase = createClient();
    const { data } = await supabase.from("blast_items").select("*").order("batch_index");
    const mapped = (data ?? []).map(mapBlastItem);
    setBlastItems(mapped);
    return mapped;
  }

  async function loadBlastClaimRequests(): Promise<BlastClaimRequest[]> {
    const supabase = createClient();
    const { data } = await supabase.from("blast_claim_requests").select("*").order("created_at", { ascending: false });
    const mapped = (data ?? []).map(mapBlastClaimRequest);
    setBlastClaimRequests(mapped);
    return mapped;
  }

  // Admin-session-only compute-on-load sweep for all three blast batch/
  // expiry rules (see lib/blasting.ts computeBlastSweep for the actual
  // math). Mirrors sweepAutoSecondAssign's admin-only convention: unlocking
  // a batch only ever changes rows already scoped to their own
  // salesperson, so it doesn't need to run under every session -- but it
  // does mean batches only advance while an admin's session loads the app.
  // ponytail: same accepted lag as sweepAutoSecondAssign. Upgrade path: a
  // real cron/edge function sweep if this needs to run without an admin
  // logging in.
  function sweepBlastRequests(requestsList: BlastRequest[], itemsList: BlastItem[], isAdmin: boolean) {
    if (!isAdmin) return;
    const { toUnlock, toExpireItems, toExpireRequests } = computeBlastSweep(requestsList, itemsList);
    if (toUnlock.length === 0 && toExpireItems.length === 0 && toExpireRequests.length === 0) return;
    const now = new Date().toISOString();
    setBlastItems((prev) =>
      prev.map((i) => {
        if (toUnlock.includes(i.id)) return { ...i, unlockedAt: now };
        if (toExpireItems.includes(i.id)) return { ...i, status: "EXPIRED" as const };
        return i;
      })
    );
    if (toExpireRequests.length > 0) {
      setBlastRequests((prev) => prev.map((r) => (toExpireRequests.includes(r.id) ? { ...r, status: "EXPIRED" as const } : r)));
    }
    const supabase = createClient();
    for (const id of toUnlock) supabase.from("blast_items").update({ unlocked_at: now }).eq("id", id).then(() => {});
    for (const id of toExpireItems) supabase.from("blast_items").update({ status: "EXPIRED" }).eq("id", id).then(() => {});
    for (const id of toExpireRequests) supabase.from("blast_requests").update({ status: "EXPIRED" }).eq("id", id).then(() => {});
  }

  // Auto-removal for both pools: any assignee slot (1, 2, or 3 -- all three
  // are nullable now that a customer can go unassigned) sitting stale for
  // 30+ days (active pool) or 60+ days (potential pool) with no activity
  // logged by that assignee gets cleared. No cron infra exists, so this
  // runs as a compute-on-load sweep scoped to what the current session is
  // allowed to touch: their own slots, or (for an admin) every slot.
  // Staleness calc lives in lib/inactiveListings.ts, shared with the
  // Inactive Listings warning tab (same thresholds, 5 days earlier).
  // ponytail: compute-on-load sweep, not real-time. Upgrade to a cron/edge
  // function sweep if sub-day precision ever matters.
  function sweepStalePool(customersList: Customer[], activitiesList: Activity[], assignmentEvents: AssignmentEvent[], tasksList: Task[], forUserId: string, isAdmin: boolean) {
    const stale = computeSlotAges(customersList, activitiesList, assignmentEvents, tasksList)
      .filter(isStalePastPull)
      .filter((age) => isAdmin || age.userId === forUserId)
      .map((age) => ({ customerId: age.customerId, userId: age.userId }));
    if (stale.length === 0) return;
    setCustomerAssignments((prev) => prev.filter((s) => !stale.some((x) => x.customerId === s.customerId && x.userId === s.userId)));
    const supabase = createClient();
    for (const { customerId, userId } of stale) {
      supabase.from("customer_assignments").delete().eq("customer_id", customerId).eq("user_id", userId).then(({ error }) => {
        if (error) seatWriteFailed(error.message);
      });
    }
  }

  async function loadTasks(): Promise<Task[]> {
    const supabase = createClient();
    const { data } = await supabase.from("tasks").select("*").order("created_at");
    const mapped = (data ?? []).map(mapTask);
    setTasks(mapped);
    return mapped;
  }

  useEffect(() => {
    const supabase = createClient();
    supabase.auth.getUser().then(async ({ data }) => {
      if (data.user) {
        const loadResults = await Promise.all([
          loadTeams(),
          loadUsers(),
          loadAreas(),
          loadSubAreas(),
          loadBusinessTagIndustries(),
          loadBusinessTagCategories(),
          loadBusinessTagTypes(),
          loadLeadSources(),
          loadPropertyTypes(),
          loadPurposes(),
          loadLanguages(),
          loadFirsttimeBranchTypes(),
          loadRaces(),
          loadTargetRaces(),
          loadTargetTypes(),
          loadFieldRequirements(),
          loadStages(),
          loadCustomers(),
          loadTasks(),
        ]);
        const loadedUsers = loadResults[1];
        const loadedCustomers = loadResults[17];
        const loadedTasks = loadResults[18];
        const loadedActivities = await loadActivities(loadedUsers);
        await loadChangeLog();
        const loadedAssignments = await loadCustomerAssignments();
        await loadParttimeTeams();
        await loadDealClosures();
        await loadSalesTargets();
        const loadedAssignmentEvents = await loadAssignmentEvents();
        await loadStageEvents();
        await loadRemovalReasons();
        await loadRemovalRequests();
        await loadCustomerDeleteRequests();
        const loadedBlastRequests = await loadBlastRequests();
        const loadedBlastItems = await loadBlastItems();
        await loadBlastClaimRequests();
        const profile = loadedUsers.find((u) => u.id === data.user!.id);
        if (profile) {
          setCurrentUserId(profile.id);
          const { data: tokenRow } = await supabase.from("profiles").select("session_token").eq("id", profile.id).single();
          mySessionTokenRef.current = (tokenRow as any)?.session_token ?? null;
          sweepStalePool(attachSeats(loadedCustomers, loadedAssignments), loadedActivities, loadedAssignmentEvents, loadedTasks, profile.id, profile.role === "ADMIN");
          sweepBlastRequests(loadedBlastRequests, loadedBlastItems, profile.role === "ADMIN");
        }
      }
      setInitialized(true);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!currentUserId) return;
    const supabase = createClient();
    const entries: RealtimeTableEntry[] = [
      { table: "profiles", setState: (fn) => setUsers(fn), mapRow: mapProfile, keyOf: (x) => x.id },
      { table: "parttime_teams", setState: (fn) => setParttimeTeams(fn), mapRow: mapParttimeTeam, keyOf: (x) => `${x.userId}|${x.teamId}` },
      { table: "teams", setState: (fn) => setTeams(fn), mapRow: mapTeam, keyOf: (x) => x.id },
      { table: "areas", setState: (fn) => setAreas(fn), mapRow: mapArea, keyOf: (x) => x.id },
      { table: "sub_areas", setState: (fn) => setSubAreas(fn), mapRow: mapSubArea, keyOf: (x) => x.id },
      { table: "business_tag_industries", setState: (fn) => setBusinessTagIndustries(fn), mapRow: mapBusinessTagIndustry, keyOf: (x) => x.id },
      { table: "business_tag_categories", setState: (fn) => setBusinessTagCategories(fn), mapRow: mapBusinessTagCategory, keyOf: (x) => x.id },
      { table: "business_tag_types", setState: (fn) => setBusinessTagTypes(fn), mapRow: mapBusinessTagType, keyOf: (x) => x.id },
      { table: "lead_sources", setState: (fn) => setLeadSources(fn), mapRow: mapLeadSource, keyOf: (x) => x.id },
      { table: "property_types", setState: (fn) => setPropertyTypes(fn), mapRow: mapPropertyType, keyOf: (x) => x.id },
      { table: "purposes", setState: (fn) => setPurposes(fn), mapRow: mapPurpose, keyOf: (x) => x.id },
      { table: "languages", setState: (fn) => setLanguages(fn), mapRow: mapLanguage, keyOf: (x) => x.id },
      { table: "firsttime_branch_types", setState: (fn) => setFirsttimeBranchTypes(fn), mapRow: mapFirsttimeBranchType, keyOf: (x) => x.id },
      { table: "races", setState: (fn) => setRaces(fn), mapRow: mapRace, keyOf: (x) => x.id },
      { table: "target_races", setState: (fn) => setTargetRaces(fn), mapRow: mapTargetRace, keyOf: (x) => x.id },
      { table: "target_types", setState: (fn) => setTargetTypes(fn), mapRow: mapTargetType, keyOf: (x) => x.id },
      { table: "mandatory_field_settings", setState: (fn) => setFieldRequirements(fn), mapRow: mapFieldRequirement, keyOf: (x) => x.fieldKey },
      { table: "pipeline_stages", setState: (fn) => setStages(fn), mapRow: mapStage, keyOf: (x) => x.id },
      { table: "customers", setState: (fn) => setCustomers(fn), mapRow: mapCustomer, keyOf: (x) => x.id },
      { table: "customer_assignments", setState: (fn) => setCustomerAssignments(fn), mapRow: mapCustomerAssignment, keyOf: (x) => x.id },
      { table: "activities", setState: (fn) => setActivities(fn), mapRow: (row) => mapActivity(row, new Map(usersRef.current.map((u) => [u.id, u]))), keyOf: (x) => x.id },
      { table: "customer_change_log", setState: (fn) => setChangeLog(fn), mapRow: mapChangeLog, keyOf: (x) => x.id },
      { table: "deal_closures", setState: (fn) => setDealClosures(fn), mapRow: mapDealClosure, keyOf: (x) => x.id },
      { table: "sales_targets", setState: (fn) => setSalesTargets(fn), mapRow: mapSalesTarget, keyOf: (x) => x.id },
      { table: "assignment_events", setState: (fn) => setAssignmentEvents(fn), mapRow: mapAssignmentEvent, keyOf: (x) => x.id },
      { table: "stage_events", setState: (fn) => setStageEvents(fn), mapRow: mapStageEvent, keyOf: (x) => x.id },
      { table: "removal_reasons", setState: (fn) => setRemovalReasons(fn), mapRow: mapRemovalReason, keyOf: (x) => x.id },
      { table: "removal_requests", setState: (fn) => setRemovalRequests(fn), mapRow: mapRemovalRequest, keyOf: (x) => x.id },
      { table: "customer_delete_requests", setState: (fn) => setCustomerDeleteRequests(fn), mapRow: mapCustomerDeleteRequest, keyOf: (x) => x.id },
      { table: "blast_requests", setState: (fn) => setBlastRequests(fn), mapRow: mapBlastRequest, keyOf: (x) => x.id },
      { table: "blast_items", setState: (fn) => setBlastItems(fn), mapRow: mapBlastItem, keyOf: (x) => x.id },
      { table: "blast_claim_requests", setState: (fn) => setBlastClaimRequests(fn), mapRow: mapBlastClaimRequest, keyOf: (x) => x.id },
      { table: "tasks", setState: (fn) => setTasks(fn), mapRow: mapTask, keyOf: (x) => x.id },
    ];
    const channel = supabase.channel("db-changes");
    for (const entry of entries) {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table: entry.table },
        (payload: RealtimePostgresChangesPayload<Record<string, any>>) => applyRealtimeChange(entry, payload)
      );
    }
    channel.subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [currentUserId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Separate from the whole-store sync channel above -- different concern
  // (one filtered row, not the whole table) and it needs to call logout()
  // directly rather than merge a row into state.
  useEffect(() => {
    if (!currentUserId) return;
    const supabase = createClient();
    const channel = supabase
      .channel("session-guard")
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${currentUserId}` },
        (payload: RealtimePostgresChangesPayload<Record<string, any>>) => {
          if (((payload.new as any).session_token ?? null) !== mySessionTokenRef.current) {
            sessionStorage.setItem("bizlocate_kicked", "1");
            logout();
          }
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [currentUserId]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentUser = useMemo(
    () => users.find((u) => u.id === currentUserId) ?? null,
    [users, currentUserId]
  );

  async function login(email: string, password: string): Promise<LoginResult> {
    const supabase = createClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error || !data.user) {
      return { ok: false, error: "Invalid email or password." };
    }
    const loadResults = await Promise.all([
      loadTeams(),
      loadUsers(),
      loadAreas(),
      loadSubAreas(),
      loadBusinessTagIndustries(),
      loadBusinessTagCategories(),
      loadBusinessTagTypes(),
      loadLeadSources(),
      loadPropertyTypes(),
      loadPurposes(),
      loadLanguages(),
      loadFirsttimeBranchTypes(),
      loadRaces(),
      loadTargetRaces(),
      loadTargetTypes(),
      loadFieldRequirements(),
      loadStages(),
      loadCustomers(),
      loadTasks(),
    ]);
    const loadedUsers = loadResults[1];
    const loadedCustomers = loadResults[17];
    const loadedTasks = loadResults[18];
    const loadedActivities = await loadActivities(loadedUsers);
    await loadChangeLog();
    const loadedAssignments = await loadCustomerAssignments();
    await loadParttimeTeams();
    await loadDealClosures();
    await loadSalesTargets();
    const loadedAssignmentEvents = await loadAssignmentEvents();
    await loadStageEvents();
    await loadRemovalReasons();
    await loadRemovalRequests();
    await loadCustomerDeleteRequests();
    const loadedBlastRequests = await loadBlastRequests();
    const loadedBlastItems = await loadBlastItems();
    await loadBlastClaimRequests();
    const profile = loadedUsers.find((u) => u.id === data.user.id);
    if (!profile || !profile.active) {
      await supabase.auth.signOut();
      return { ok: false, error: "This account has no CRM profile set up. Contact your administrator." };
    }
    const sessionToken = crypto.randomUUID();
    mySessionTokenRef.current = sessionToken;
    const { error: tokenError } = await supabase.from("profiles").update({ session_token: sessionToken }).eq("id", profile.id);
    if (tokenError) console.error("Failed to set session_token:", tokenError);
    setCurrentUserId(profile.id);
    sweepStalePool(attachSeats(loadedCustomers, loadedAssignments), loadedActivities, loadedAssignmentEvents, loadedTasks, profile.id, profile.role === "ADMIN");
    sweepBlastRequests(loadedBlastRequests, loadedBlastItems, profile.role === "ADMIN");
    return { ok: true };
  }

  function logout() {
    const supabase = createClient();
    supabase.auth.signOut();
    setCurrentUserId(null);
    setCustomers([]);
    setCustomerAssignments([]);
  }

  const visibleCustomers = useMemo(() => {
    if (!currentUser) return [];
    if (currentUser.role === "ADMIN") return customers;
    if (currentUser.role === "MANAGER") {
      return customers;
    }
    return customers.filter((c) => assigneeSlots(c).includes(currentUser.id));
  }, [customers, currentUser]);

  async function addUser(input: { name: string; email: string; phone: string; ic: string | null; role: User["role"]; teamId: string | null; activePoolLimit: number | null; inactivePoolLimit: number | null; password?: string }) {
    const res = await fetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const body = await res.json();
    if (!res.ok) {
      return { error: body.error ?? "Could not create user." };
    }
    await loadUsers();
    return { tempPassword: body.tempPassword as string };
  }

  async function updateUser(id: string, input: { name: string; email: string; phone: string; ic: string | null; role: Role; teamId: string | null; activePoolLimit: number | null; inactivePoolLimit: number | null; active: boolean }) {
    const res = await fetch(`/api/admin/users/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const body = await res.json();
    if (!res.ok) {
      return { error: body.error ?? "Could not update user." };
    }
    setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, ...input } : u)));
    return { ok: true };
  }

  function updateUserRole(id: string, role: Role) {
    const target = users.find((u) => u.id === id);
    if (!target) return;
    const prevRole = target.role;
    setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, role } : u)));
    const supabase = createClient();
    supabase
      .from("profiles")
      .update({ role })
      .eq("id", id)
      .then(({ error }) => {
        if (error) setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, role: prevRole } : u)));
      });
  }

  function updateUserTeam(id: string, teamId: string | null) {
    const target = users.find((u) => u.id === id);
    if (!target) return;
    const prevTeamId = target.teamId;
    setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, teamId } : u)));
    const supabase = createClient();
    supabase
      .from("profiles")
      .update({ team_id: teamId })
      .eq("id", id)
      .then(({ error }) => {
        if (error) setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, teamId: prevTeamId } : u)));
      });
  }

  function setParttimeTeam(userId: string, teamId: string, on: boolean) {
    const row = { userId, teamId };
    const same = (r: ParttimeTeam) => r.userId === userId && r.teamId === teamId;
    const add = () => setParttimeTeams((prev) => [...prev.filter((r) => !same(r)), row]);
    const remove = () => setParttimeTeams((prev) => prev.filter((r) => !same(r)));
    (on ? add : remove)();
    const table = createClient().from("parttime_teams");
    const write = on
      ? table.insert({ user_id: userId, team_id: teamId })
      : table.delete().eq("user_id", userId).eq("team_id", teamId);
    write.then(({ error }) => {
      if (!error) return;
      (on ? remove : add)();
      alert(`Could not save Part-time Sales: ${error.message}`);
    });
  }

  function updateUserPoolLimit(id: string, pool: PoolStatus, limit: number | null) {
    const target = users.find((u) => u.id === id);
    if (!target) return;
    const field = pool === "ACTIVE" ? "activePoolLimit" : "inactivePoolLimit";
    const column = pool === "ACTIVE" ? "active_pool_limit" : "inactive_pool_limit";
    const prevLimit = target[field];
    setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, [field]: limit } : u)));
    const supabase = createClient();
    supabase
      .from("profiles")
      .update({ [column]: limit })
      .eq("id", id)
      .then(({ error }) => {
        if (error) setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, [field]: prevLimit } : u)));
      });
  }

  function updateUserAutoAssign(id: string, enabled: boolean) {
    const target = users.find((u) => u.id === id);
    if (!target) return;
    const prevEnabled = target.autoAssignEnabled;
    setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, autoAssignEnabled: enabled } : u)));
    const supabase = createClient();
    supabase
      .from("profiles")
      .update({ auto_assign_enabled: enabled })
      .eq("id", id)
      .then(({ error }) => {
        if (error) setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, autoAssignEnabled: prevEnabled } : u)));
      });
  }

  async function deleteUser(id: string) {
    const res = await fetch(`/api/admin/users/${id}`, { method: "DELETE" });
    const body = await res.json();
    if (!res.ok) {
      return { ok: false, error: body.error ?? "Could not delete user." };
    }
    setUsers((prev) => prev.filter((u) => u.id !== id));
    return { ok: true };
  }

  async function resetUserPassword(id: string, password?: string) {
    const res = await fetch(`/api/admin/users/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const body = await res.json();
    if (!res.ok) {
      return { error: body.error ?? "Could not reset password." };
    }
    return { tempPassword: body.tempPassword as string };
  }

  function addTeam(name: string, managerId: string | null) {
    const supabase = createClient();
    supabase
      .from("teams")
      .insert({ name, manager_id: managerId })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setTeams((prev) => [...prev, mapTeam(data)]);
      });
  }

  function updateTeam(id: string, name: string, managerId: string | null) {
    setTeams((prev) => prev.map((t) => (t.id === id ? { ...t, name, managerId } : t)));
    const supabase = createClient();
    supabase.from("teams").update({ name, manager_id: managerId }).eq("id", id).then(() => {});
  }

  function deleteTeam(id: string) {
    const memberCount = users.filter((u) => u.teamId === id).length;
    if (memberCount > 0) {
      return { ok: false, error: `${memberCount} member(s) are in this team. Remove them first.` };
    }
    setTeams((prev) => prev.filter((t) => t.id !== id));
    const supabase = createClient();
    supabase.from("teams").delete().eq("id", id).then(() => {});
    return { ok: true };
  }

  function addArea(name: string) {
    const supabase = createClient();
    supabase
      .from("areas")
      .insert({ name })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setAreas((prev) => [...prev, mapArea(data)]);
      });
  }

  function updateArea(id: string, name: string) {
    setAreas((prev) => prev.map((a) => (a.id === id ? { ...a, name } : a)));
    const supabase = createClient();
    supabase.from("areas").update({ name }).eq("id", id).then(() => {});
  }

  // Team-wide auto second-assign switch. Switching back ON stamps the resume
  // time: a customer whose due date already passed before this moment is
  // never auto-assigned (the sweep treats that as "missed the window").
  function updateTeamAutoAssign(id: string, enabled: boolean) {
    const target = teams.find((t) => t.id === id);
    if (!target) return;
    const prev = { autoAssignEnabled: target.autoAssignEnabled, autoAssignResumedAt: target.autoAssignResumedAt };
    const nowIso = new Date().toISOString();
    const resuming = enabled && !target.autoAssignEnabled;
    setTeams((all) => all.map((t) => (t.id === id ? { ...t, autoAssignEnabled: enabled, ...(resuming ? { autoAssignResumedAt: nowIso } : {}) } : t)));
    createClient()
      .from("teams")
      .update(resuming ? { auto_assign_enabled: true, auto_assign_resumed_at: nowIso } : { auto_assign_enabled: enabled })
      .eq("id", id)
      .then(({ error }) => {
        if (error) {
          console.error("updateTeamAutoAssign failed", error);
          setTeams((all) => all.map((t) => (t.id === id ? { ...t, ...prev } : t)));
        }
      });
  }

  function deleteArea(id: string) {
    setAreas((prev) => prev.filter((a) => a.id !== id));
    setSubAreas((prev) => prev.filter((s) => s.areaId !== id));
    const supabase = createClient();
    supabase.from("areas").delete().eq("id", id).then(() => {});
  }

  function addSubArea(areaId: string, name: string) {
    const supabase = createClient();
    supabase
      .from("sub_areas")
      .insert({ area_id: areaId, name })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setSubAreas((prev) => [...prev, mapSubArea(data)]);
      });
  }

  function updateSubArea(id: string, name: string) {
    setSubAreas((prev) => prev.map((s) => (s.id === id ? { ...s, name } : s)));
    const supabase = createClient();
    supabase.from("sub_areas").update({ name }).eq("id", id).then(() => {});
  }

  function deleteSubArea(id: string) {
    setSubAreas((prev) => prev.filter((s) => s.id !== id));
    const supabase = createClient();
    supabase.from("sub_areas").delete().eq("id", id).then(() => {});
  }

  function previewAreaCsv(csvText: string): CsvPreview {
    return parseAreaCsv(csvText, areas, subAreas);
  }

  async function confirmAreaCsvImport(preview: CsvPreview) {
    const supabase = createClient();
    try {
      let areasCreated = 0;
      let subAreasCreated = 0;
      for (const entry of preview.approvedAreas) {
        let areaId: string;
        if (entry.isNew) {
          const { data, error } = await supabase.from("areas").insert({ name: entry.name }).select().single();
          if (error || !data) throw new Error(error?.message ?? `Could not create area "${entry.name}".`);
          areaId = data.id;
          areasCreated++;
        } else {
          const existing = areas.find((a) => a.name.toLowerCase() === entry.name.toLowerCase());
          if (!existing) throw new Error(`Area "${entry.name}" not found.`);
          areaId = existing.id;
        }
        const { data: inserted, error: subError } = await supabase
          .from("sub_areas")
          .upsert(
            entry.subAreaNames.map((name) => ({ area_id: areaId, name })),
            { onConflict: "area_id,name", ignoreDuplicates: true }
          )
          .select();
        if (subError) throw new Error(subError.message);
        subAreasCreated += inserted?.length ?? 0;
      }
      await Promise.all([loadAreas(), loadSubAreas()]);
      return { ok: true, areasCreated, subAreasCreated };
    } catch (err) {
      await Promise.all([loadAreas(), loadSubAreas()]);
      return { ok: false, areasCreated: 0, subAreasCreated: 0, error: err instanceof Error ? err.message : "Import failed." };
    }
  }

  function addBusinessTagIndustry(name: string) {
    const supabase = createClient();
    supabase
      .from("business_tag_industries")
      .insert({ name })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setBusinessTagIndustries((prev) => [...prev, mapBusinessTagIndustry(data)]);
      });
  }

  function updateBusinessTagIndustry(id: string, name: string) {
    setBusinessTagIndustries((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("business_tag_industries").update({ name }).eq("id", id).then(() => {});
  }

  function deleteBusinessTagIndustry(id: string) {
    setBusinessTagIndustries((prev) => prev.filter((i) => i.id !== id));
    const removedCategoryIds = businessTagCategories.filter((c) => c.industryId === id).map((c) => c.id);
    setBusinessTagCategories((prev) => prev.filter((c) => c.industryId !== id));
    setBusinessTagTypes((prev) => prev.filter((t) => !removedCategoryIds.includes(t.categoryId)));
    const supabase = createClient();
    supabase.from("business_tag_industries").delete().eq("id", id).then(() => {});
  }

  function addBusinessTagCategory(industryId: string, name: string) {
    const supabase = createClient();
    supabase
      .from("business_tag_categories")
      .insert({ industry_id: industryId, name })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setBusinessTagCategories((prev) => [...prev, mapBusinessTagCategory(data)]);
      });
  }

  function updateBusinessTagCategory(id: string, name: string) {
    setBusinessTagCategories((prev) => prev.map((c) => (c.id === id ? { ...c, name } : c)));
    const supabase = createClient();
    supabase.from("business_tag_categories").update({ name }).eq("id", id).then(() => {});
  }

  function deleteBusinessTagCategory(id: string) {
    setBusinessTagCategories((prev) => prev.filter((c) => c.id !== id));
    setBusinessTagTypes((prev) => prev.filter((t) => t.categoryId !== id));
    const supabase = createClient();
    supabase.from("business_tag_categories").delete().eq("id", id).then(() => {});
  }

  function addBusinessTagType(categoryId: string, name: string) {
    const supabase = createClient();
    supabase
      .from("business_tag_types")
      .insert({ category_id: categoryId, name })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setBusinessTagTypes((prev) => [...prev, mapBusinessTagType(data)]);
      });
  }

  function updateBusinessTagType(id: string, name: string) {
    setBusinessTagTypes((prev) => prev.map((t) => (t.id === id ? { ...t, name } : t)));
    const supabase = createClient();
    supabase.from("business_tag_types").update({ name }).eq("id", id).then(() => {});
  }

  function deleteBusinessTagType(id: string) {
    setBusinessTagTypes((prev) => prev.filter((t) => t.id !== id));
    const supabase = createClient();
    supabase.from("business_tag_types").delete().eq("id", id).then(() => {});
  }

  function addLeadSource(name: string) {
    const supabase = createClient();
    supabase.from("lead_sources").insert({ name }).select().single().then(({ data, error }) => {
      if (!error && data) setLeadSources((prev) => [...prev, mapLeadSource(data)]);
    });
  }
  function updateLeadSource(id: string, name: string) {
    setLeadSources((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("lead_sources").update({ name }).eq("id", id).then(() => {});
  }
  function deleteLeadSource(id: string) {
    setLeadSources((prev) => prev.filter((i) => i.id !== id));
    const supabase = createClient();
    supabase.from("lead_sources").delete().eq("id", id).then(() => {});
  }

  function addPropertyType(name: string) {
    const supabase = createClient();
    supabase.from("property_types").insert({ name }).select().single().then(({ data, error }) => {
      if (!error && data) setPropertyTypes((prev) => [...prev, mapPropertyType(data)]);
    });
  }
  function updatePropertyType(id: string, name: string) {
    setPropertyTypes((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("property_types").update({ name }).eq("id", id).then(() => {});
  }
  function deletePropertyType(id: string) {
    setPropertyTypes((prev) => prev.filter((i) => i.id !== id));
    const supabase = createClient();
    supabase.from("property_types").delete().eq("id", id).then(() => {});
  }

  function addPurpose(name: string) {
    const supabase = createClient();
    supabase.from("purposes").insert({ name }).select().single().then(({ data, error }) => {
      if (!error && data) setPurposes((prev) => [...prev, mapPurpose(data)]);
    });
  }
  function updatePurpose(id: string, name: string) {
    setPurposes((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("purposes").update({ name }).eq("id", id).then(() => {});
  }
  function deletePurpose(id: string) {
    setPurposes((prev) => prev.filter((i) => i.id !== id));
    const supabase = createClient();
    supabase.from("purposes").delete().eq("id", id).then(() => {});
  }

  function addLanguage(name: string) {
    const supabase = createClient();
    supabase.from("languages").insert({ name }).select().single().then(({ data, error }) => {
      if (!error && data) setLanguages((prev) => [...prev, mapLanguage(data)]);
    });
  }
  function updateLanguage(id: string, name: string) {
    setLanguages((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("languages").update({ name }).eq("id", id).then(() => {});
  }
  function deleteLanguage(id: string) {
    setLanguages((prev) => prev.filter((i) => i.id !== id));
    const supabase = createClient();
    supabase.from("languages").delete().eq("id", id).then(() => {});
  }

  function addFirsttimeBranchType(name: string) {
    const supabase = createClient();
    supabase.from("firsttime_branch_types").insert({ name }).select().single().then(({ data, error }) => {
      if (!error && data) setFirsttimeBranchTypes((prev) => [...prev, mapFirsttimeBranchType(data)]);
    });
  }
  function updateFirsttimeBranchType(id: string, name: string) {
    setFirsttimeBranchTypes((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("firsttime_branch_types").update({ name }).eq("id", id).then(() => {});
  }
  function deleteFirsttimeBranchType(id: string) {
    setFirsttimeBranchTypes((prev) => prev.filter((i) => i.id !== id));
    const supabase = createClient();
    supabase.from("firsttime_branch_types").delete().eq("id", id).then(() => {});
  }

  function addRace(name: string) {
    const supabase = createClient();
    supabase.from("races").insert({ name }).select().single().then(({ data, error }) => {
      if (!error && data) setRaces((prev) => [...prev, mapRace(data)]);
    });
  }
  function updateRace(id: string, name: string) {
    setRaces((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("races").update({ name }).eq("id", id).then(() => {});
  }
  function deleteRace(id: string) {
    setRaces((prev) => prev.filter((i) => i.id !== id));
    const supabase = createClient();
    supabase.from("races").delete().eq("id", id).then(() => {});
  }

  function addTargetRace(name: string) {
    const supabase = createClient();
    supabase.from("target_races").insert({ name }).select().single().then(({ data, error }) => {
      if (!error && data) setTargetRaces((prev) => [...prev, mapTargetRace(data)]);
    });
  }
  function updateTargetRace(id: string, name: string) {
    setTargetRaces((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("target_races").update({ name }).eq("id", id).then(() => {});
  }
  function deleteTargetRace(id: string) {
    setTargetRaces((prev) => prev.filter((i) => i.id !== id));
    const supabase = createClient();
    supabase.from("target_races").delete().eq("id", id).then(() => {});
  }

  function addTargetType(name: string) {
    const supabase = createClient();
    supabase.from("target_types").insert({ name }).select().single().then(({ data, error }) => {
      if (!error && data) setTargetTypes((prev) => [...prev, mapTargetType(data)]);
    });
  }
  function updateTargetType(id: string, name: string) {
    setTargetTypes((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("target_types").update({ name }).eq("id", id).then(() => {});
  }
  function deleteTargetType(id: string) {
    setTargetTypes((prev) => prev.filter((i) => i.id !== id));
    const supabase = createClient();
    supabase.from("target_types").delete().eq("id", id).then(() => {});
  }

  function addRemovalReason(name: string) {
    const supabase = createClient();
    supabase.from("removal_reasons").insert({ name }).select().single().then(({ data, error }) => {
      if (!error && data) setRemovalReasons((prev) => [...prev, mapRemovalReason(data)]);
    });
  }
  function updateRemovalReason(id: string, name: string) {
    setRemovalReasons((prev) => prev.map((i) => (i.id === id ? { ...i, name } : i)));
    const supabase = createClient();
    supabase.from("removal_reasons").update({ name }).eq("id", id).then(() => {});
  }
  function deleteRemovalReason(id: string) {
    setRemovalReasons((prev) => prev.filter((i) => i.id !== id));
    const supabase = createClient();
    supabase.from("removal_reasons").delete().eq("id", id).then(() => {});
  }

  function updateFieldRequirement(fieldKey: string, required: boolean) {
    setFieldRequirements((prev) => prev.map((f) => (f.fieldKey === fieldKey ? { ...f, required } : f)));
    const supabase = createClient();
    supabase.from("mandatory_field_settings").upsert({ field_key: fieldKey, required }).then(() => {});
  }

  function previewBusinessTagCsv(csvText: string): CsvBusinessTagPreview {
    return parseBusinessTagCsv(csvText, businessTagIndustries, businessTagCategories, businessTagTypes);
  }

  async function confirmBusinessTagCsvImport(preview: CsvBusinessTagPreview) {
    const supabase = createClient();
    try {
      let industriesCreated = 0;
      let categoriesCreated = 0;
      let typesCreated = 0;
      for (const industryEntry of preview.approvedIndustries) {
        let industryId: string;
        if (industryEntry.isNew) {
          const { data, error } = await supabase.from("business_tag_industries").insert({ name: industryEntry.name }).select().single();
          if (error || !data) throw new Error(error?.message ?? `Could not create industry "${industryEntry.name}".`);
          industryId = data.id;
          industriesCreated++;
        } else {
          const existing = businessTagIndustries.find((i) => i.name.toLowerCase() === industryEntry.name.toLowerCase());
          if (!existing) throw new Error(`Industry "${industryEntry.name}" not found.`);
          industryId = existing.id;
        }
        for (const categoryEntry of industryEntry.categories) {
          let categoryId: string;
          if (categoryEntry.isNew) {
            const { data, error } = await supabase
              .from("business_tag_categories")
              .insert({ industry_id: industryId, name: categoryEntry.name })
              .select()
              .single();
            if (error || !data) throw new Error(error?.message ?? `Could not create category "${categoryEntry.name}".`);
            categoryId = data.id;
            categoriesCreated++;
          } else {
            const existing = businessTagCategories.find(
              (c) => c.industryId === industryId && c.name.toLowerCase() === categoryEntry.name.toLowerCase()
            );
            if (!existing) throw new Error(`Category "${categoryEntry.name}" not found.`);
            categoryId = existing.id;
          }
          const { data: inserted, error: typeError } = await supabase
            .from("business_tag_types")
            .upsert(
              categoryEntry.typeNames.map((name) => ({ category_id: categoryId, name })),
              { onConflict: "category_id,name", ignoreDuplicates: true }
            )
            .select();
          if (typeError) throw new Error(typeError.message);
          typesCreated += inserted?.length ?? 0;
        }
      }
      await Promise.all([loadBusinessTagIndustries(), loadBusinessTagCategories(), loadBusinessTagTypes()]);
      return { ok: true, industriesCreated, categoriesCreated, typesCreated };
    } catch (err) {
      await Promise.all([loadBusinessTagIndustries(), loadBusinessTagCategories(), loadBusinessTagTypes()]);
      return {
        ok: false,
        industriesCreated: 0,
        categoriesCreated: 0,
        typesCreated: 0,
        error: err instanceof Error ? err.message : "Import failed.",
      };
    }
  }

  async function addStage(name: string, isDefault: boolean) {
    const supabase = createClient();
    if (isDefault) {
      await supabase.from("pipeline_stages").update({ is_default: false }).eq("is_default", true);
    }
    const order = Math.max(0, ...stages.map((s) => s.order)) + 1;
    const { data, error } = await supabase
      .from("pipeline_stages")
      .insert({ name, order, is_default: isDefault })
      .select()
      .single();
    if (!error && data) {
      setStages((prev) => [...(isDefault ? prev.map((s) => ({ ...s, isDefault: false })) : prev), mapStage(data)]);
    }
  }

  function renameStage(id: string, name: string) {
    setStages((prev) => prev.map((s) => (s.id === id ? { ...s, name } : s)));
    const supabase = createClient();
    supabase.from("pipeline_stages").update({ name }).eq("id", id).then(() => {});
  }

  function updateStageRequiresAmount(id: string, requiresAmount: boolean) {
    setStages((prev) => prev.map((s) => (s.id === id ? { ...s, requiresAmount } : s)));
    const supabase = createClient();
    supabase.from("pipeline_stages").update({ requires_amount: requiresAmount }).eq("id", id).then(() => {});
  }

  function updateStageExcludeFromAutoAssign(id: string, excluded: boolean) {
    setStages((prev) => prev.map((s) => (s.id === id ? { ...s, excludeFromAutoAssign: excluded } : s)));
    const supabase = createClient();
    supabase.from("pipeline_stages").update({ exclude_from_auto_assign: excluded }).eq("id", id).then(() => {});
  }

  // Optimistic upsert on (user_id, year_month): updates the local row if one
  // exists for this user+month, otherwise appends a temp-id row until the
  // server response replaces it.
  function upsertSalesTarget(userId: string, yearMonth: string, amount: number) {
    if (!currentUser) return;
    const now = new Date().toISOString();
    setSalesTargets((prev) => {
      const existing = prev.find((t) => t.userId === userId && t.yearMonth === yearMonth);
      if (existing) return prev.map((t) => (t === existing ? { ...t, amount, updatedAt: now } : t));
      return [...prev, { id: `temp-${userId}-${yearMonth}`, userId, yearMonth, amount, setBy: currentUser.id, createdAt: now, updatedAt: now }];
    });
    const supabase = createClient();
    supabase
      .from("sales_targets")
      .upsert({ user_id: userId, year_month: yearMonth, amount, set_by: currentUser.id }, { onConflict: "user_id,year_month" })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) {
          const mapped = mapSalesTarget(data);
          setSalesTargets((prev) => prev.map((t) => (t.userId === userId && t.yearMonth === yearMonth ? mapped : t)));
        }
      });
  }

  function reorderList(table: ReorderTable, ids: string[]) {
    const setters = {
      areas: setAreas,
      sub_areas: setSubAreas,
      business_tag_industries: setBusinessTagIndustries,
      business_tag_categories: setBusinessTagCategories,
      business_tag_types: setBusinessTagTypes,
      lead_sources: setLeadSources,
      property_types: setPropertyTypes,
      purposes: setPurposes,
      languages: setLanguages,
      firsttime_branch_types: setFirsttimeBranchTypes,
      races: setRaces,
      target_races: setTargetRaces,
      target_types: setTargetTypes,
      removal_reasons: setRemovalReasons,
    } as unknown as Record<ReorderTable, (fn: (prev: { id: string }[]) => { id: string }[]) => void>;
    setters[table]((prev) => applyOrder(prev, ids));
    const supabase = createClient();
    ids.forEach((id, i) => supabase.from(table).update({ sort_order: i }).eq("id", id).then(() => {}));
  }

  function moveStage(id: string, direction: -1 | 1) {
    const sorted = [...stages].sort((a, b) => a.order - b.order);
    const idx = sorted.findIndex((s) => s.id === id);
    const swapIdx = idx + direction;
    if (idx === -1 || swapIdx < 0 || swapIdx >= sorted.length) return;
    const a = sorted[idx];
    const b = sorted[swapIdx];
    setStages((prev) =>
      prev.map((s) => {
        if (s.id === a.id) return { ...s, order: b.order };
        if (s.id === b.id) return { ...s, order: a.order };
        return s;
      })
    );
    const supabase = createClient();
    supabase.from("pipeline_stages").update({ order: b.order }).eq("id", a.id).then(() => {});
    supabase.from("pipeline_stages").update({ order: a.order }).eq("id", b.id).then(() => {});
  }

  function deleteStage(id: string) {
    // Seats carry the live stage; the frozen flat `stage_N` columns are still counted
    // because they keep a foreign key to pipeline_stages until Phase 4 drops them
    // (a stale value there would make the DB refuse the delete).
    const count = customers.filter((c) => c.assignments.some((s) => s.stageId === id)).length;
    if (count > 0) {
      return { ok: false, error: `${count} customer(s) are on this stage. Move them first.` };
    }
    setStages((prev) => prev.filter((s) => s.id !== id));
    const supabase = createClient();
    supabase.from("pipeline_stages").delete().eq("id", id).then(() => {});
    return { ok: true };
  }

  function assignmentError(userId: string, pool: PoolStatus, excludeCustomerId?: string) {
    const user = users.find((u) => u.id === userId);
    const limit = pool === "ACTIVE" ? user?.activePoolLimit : user?.inactivePoolLimit;
    if (!user || limit === null || limit === undefined) return undefined;
    const count = customers.filter((c) => {
      if (c.id === excludeCustomerId) return false;
      return c.assignments.some((s) => s.userId === userId && s.pool === pool);
    }).length;
    if (count >= limit) {
      const poolLabel = pool === "ACTIVE" ? "active" : "potential";
      return `${user.name} is at their ${poolLabel} pool limit (${limit}).`;
    }
    return undefined;
  }

  async function addCustomer(input: { name: string; email: string; phone: string; assignedToUserId?: string | null; assignedToUserId2?: string | null; assignedToUserId3?: string | null } & Partial<CustomerProfileInput>) {
    const assignees = [input.assignedToUserId, input.assignedToUserId2, input.assignedToUserId3]
      .map((userId, i) => ({ userId, field: (i + 1) as 1 | 2 | 3 }))
      .filter((a): a is { userId: string; field: 1 | 2 | 3 } => !!a.userId);
    if (new Set(assignees.map((a) => a.userId)).size !== assignees.length) return { ok: false, error: "The same person can't be assigned twice." };
    for (const a of assignees) {
      const error = assignmentError(a.userId, "ACTIVE");
      if (error) return { ok: false, error };
      if (!users.find((u) => u.id === a.userId)?.teamId) return { ok: false, error: `${users.find((u) => u.id === a.userId)?.name ?? "This person"} has no team, so can't be assigned.` };
    }
    const defaultStage = stages.find((s) => s.isDefault) ?? stages[0];
    if (!defaultStage) return { ok: false, error: "No pipeline stage configured. Add one in Admin → Pipeline Stages first." };
    const profile = { ...emptyCustomerProfile, ...input };
    const supabase = createClient();
    const { data, error: dbError } = await supabase
      .from("customers")
      .insert({
        name: input.name,
        email: input.email || null,
        phone: input.phone || null,
        created_by: currentUserId,
        created_by_team_id: currentUser?.teamId ?? null,
        source_id: profile.sourceId,
        area_id: profile.areaId,
        sub_area_id: profile.subAreaId,
        property_type_id: profile.propertyTypeId,
        purpose_id: profile.purposeId,
        business_industry_id: profile.businessIndustryId,
        business_category_id: profile.businessCategoryId,
        business_type_id: profile.businessTypeId,
        race_id: profile.raceId,
        language_id: profile.languageId,
        business_name: profile.businessName || null,
        firsttime_branch_id: profile.firsttimeBranchId,
        target_race_id: profile.targetRaceId,
        target_type_id: profile.targetTypeId,
        budget_min: profile.budgetMin,
        budget_max: profile.budgetMax,
        optional_phone: profile.optionalPhone || null,
        remark: profile.remark || null,
      })
      .select()
      .single();
    if (dbError || !data) return { ok: false, error: dbError?.message ?? "Could not create customer." };
    setCustomers((prev) => [...prev, mapCustomer(data)]);
    // Initial assignment counts too, not just later reassigns — same
    // "assigned N this month" report reassignCustomer feeds.
    // Seat number = the form field (1-3) when free in that person's team, else that team's next free number.
    const usedByTeam = new Map<string, Set<number>>();
    const seatRows = assignees.map((a) => {
      const assignee = users.find((u) => u.id === a.userId)!;
      const teamId = currentUser ? seatTeamFor(assignee, currentUser, currentUser.teamId)! : assignee.teamId!;
      const used = usedByTeam.get(teamId) ?? new Set<number>();
      const slot = (!used.has(a.field) ? a.field : ([1, 2, 3] as const).find((n) => !used.has(n))!) as 1 | 2 | 3;
      used.add(slot);
      usedByTeam.set(teamId, used);
      return { customerId: data.id as string, teamId, slot, userId: a.userId, stageId: defaultStage.id as string | null };
    });
    if (seatRows.length > 0) {
      const saved = await insertSeats(seatRows);
      if (!saved) return { ok: false, error: "The customer was created but could not be assigned. Open it and assign again.", customerId: data.id as string };
      for (const r of seatRows) logAssignmentEvent(r.customerId, r.userId, r.slot);
    }
    return { ok: true, customerId: data.id as string };
  }

  function reassignCustomer(customerId: string, teamId: string, slot: 1 | 2 | 3, userId: string | null) {
    const customer = customers.find((c) => c.id === customerId);
    if (!customer) return { ok: false, error: "Customer not found." };
    const seat = customer.assignments.find((s) => s.teamId === teamId && s.slot === slot);
    if (userId && customer.assignments.some((s) => s.id !== seat?.id && s.userId === userId)) {
      return { ok: false, error: "The same person can't be assigned twice." };
    }
    if ((seat?.userId ?? null) === userId) return { ok: true };
    if (userId) {
      const error = assignmentError(userId, "ACTIVE", customerId);
      if (error) return { ok: false, error };
    }
    const supabase = createClient();
    if (!userId) {
      // clearing the seat (the seat exists: both null === null was handled above)
      setCustomerAssignments((prev) => prev.filter((s) => s.id !== seat!.id));
      supabase.from("customer_assignments").delete().eq("id", seat!.id).then(({ error }) => {
        if (error) seatWriteFailed(error.message);
      });
      return { ok: true };
    }
    // a newly (re)assigned seat always starts in the active pool at the default stage
    const defaultStage = stages.find((s) => s.isDefault) ?? stages[0];
    const stageId = defaultStage?.id ?? null;
    if (seat) {
      setCustomerAssignments((prev) => prev.map((s) => (s.id === seat.id ? { ...s, userId, pool: "ACTIVE", poolSince: null, stageId } : s)));
      supabase
        .from("customer_assignments")
        .update({ user_id: userId, pool: "ACTIVE", pool_since: null, stage_id: stageId })
        .eq("id", seat.id)
        .then(({ error }) => {
          if (error) seatWriteFailed(error.message);
        });
      logAssignmentEvent(customerId, userId, slot);
    } else {
      insertSeats([{ customerId, teamId, slot, userId, stageId }]).then((ok) => {
        if (ok) logAssignmentEvent(customerId, userId, slot);
      });
    }
    return { ok: true };
  }

  // Seat writes go straight to customer_assignments; RLS plus the
  // protect_seat_row trigger decide who may. Ids are generated here so the
  // optimistic row and the Realtime echo of the same insert are one row.
  async function insertSeats(
    rows: { customerId: string; teamId: string; slot: 1 | 2 | 3; userId: string; stageId: string | null }[]
  ): Promise<boolean> {
    const seats: CustomerAssignment[] = rows.map((r) => ({
      id: crypto.randomUUID(),
      customerId: r.customerId,
      teamId: r.teamId,
      slot: r.slot,
      userId: r.userId,
      pool: "ACTIVE",
      poolSince: null,
      stageId: r.stageId,
    }));
    setCustomerAssignments((prev) => [...prev, ...seats]);
    const { error } = await createClient()
      .from("customer_assignments")
      .insert(seats.map((s) => ({ id: s.id, customer_id: s.customerId, team_id: s.teamId, slot: s.slot, user_id: s.userId, pool: s.pool, stage_id: s.stageId })));
    if (error) {
      setCustomerAssignments((prev) => prev.filter((s) => !seats.some((n) => n.id === s.id)));
      alert(`Could not save the assignment: ${error.message}`);
      return false;
    }
    return true;
  }

  // Shared failure path for seat updates/deletes: tell the user and re-sync from the DB.
  function seatWriteFailed(message: string) {
    alert(`Could not save the change: ${message}`);
    loadCustomerAssignments();
  }

  // One row per successful assignment, for the "assigned N this month"
  // dashboard report — never called for a clear (userId === null).
  function logAssignmentEvent(customerId: string, userId: string, slot: 1 | 2 | 3) {
    const supabase = createClient();
    supabase
      .from("assignment_events")
      .insert({ customer_id: customerId, user_id: userId, slot })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setAssignmentEvents((prev) => [mapAssignmentEvent(data), ...prev]);
      });
  }

  function togglePool(customerId: string, userId: string, pool: PoolStatus) {
    const customer = customers.find((c) => c.id === customerId);
    if (!customer) return { ok: false, error: "Customer not found." };
    const seat = customer.assignments.find((s) => s.userId === userId);
    if (!seat) return { ok: false, error: "This person has no seat on this customer." };
    if (currentUser?.role !== "ADMIN" && currentUser?.id !== userId) {
      return { ok: false, error: "Only the assignee or an admin can change this pool status." };
    }
    if (pool === "INACTIVE") {
      const error = assignmentError(userId, "INACTIVE", customerId);
      if (error) return { ok: false, error };
    }
    const since = pool === "INACTIVE" ? new Date().toISOString() : null;
    setCustomerAssignments((prev) => prev.map((s) => (s.id === seat.id ? { ...s, pool, poolSince: since } : s)));
    createClient()
      .from("customer_assignments")
      .update({ pool, pool_since: since })
      .eq("id", seat.id)
      .then(({ error }) => {
        if (error) seatWriteFailed(error.message);
      });
    return { ok: true };
  }

  // Single delete path for a customer, whichever way an admin arrives at
  // it: their own initiative, or via a pending customer_delete_requests row
  // (see requestCustomerDelete). Either way, any PENDING request against
  // this customer gets closed out to APPROVED here -- so a request can
  // never end up dangling PENDING against a customer that's already gone.
  function deleteCustomer(customerId: string) {
    setCustomers((prev) => prev.filter((c) => c.id !== customerId));
    const supabase = createClient();
    supabase.from("customers").delete().eq("id", customerId).then(() => {});

    const pendingRequest = customerDeleteRequests.find((r) => r.customerId === customerId && r.status === "PENDING");
    if (pendingRequest && currentUser) {
      const now = new Date().toISOString();
      setCustomerDeleteRequests((prev) =>
        prev.map((r) => (r.id === pendingRequest.id ? { ...r, status: "APPROVED", resolvedBy: currentUser.id, resolvedAt: now } : r))
      );
      supabase
        .from("customer_delete_requests")
        .update({ status: "APPROVED", resolved_by: currentUser.id, resolved_at: now })
        .eq("id", pendingRequest.id)
        .then(() => {});
    }
  }

  // Business-profile field change log: resolves a raw stored value (a
  // lookup id, or a plain string for name/phone/businessName/remark) to
  // the human-readable text that gets written to customer_change_log, so
  // the log stays readable even if a lookup entry is later renamed.
  function resolveProfileFieldDisplay(key: string, value: unknown): string {
    if (value === null || value === undefined || value === "") return "";
    const str = String(value);
    const lookupByCamelKey: Record<string, { id: string; name: string }[]> = {
      sourceId: leadSources,
      areaId: areas,
      subAreaId: subAreas,
      propertyTypeId: propertyTypes,
      purposeId: purposes,
      businessIndustryId: businessTagIndustries,
      businessCategoryId: businessTagCategories,
      businessTypeId: businessTagTypes,
      raceId: races,
      languageId: languages,
      firsttimeBranchId: firsttimeBranchTypes,
      targetRaceId: targetRaces,
      targetTypeId: targetTypes,
    };
    const list = lookupByCamelKey[key];
    if (list) return list.find((x) => x.id === str)?.name ?? str;
    return str;
  }

  // Shared by updateCustomerProfile / updateCustomerRemark / updateCustomerIdentity:
  // diffs `patch` (camelCase keys) against `before` (the pre-update Customer),
  // resolves each changed field to display text, and inserts one
  // customer_change_log row per field that actually changed.
  // `columnMap` maps each patch key to its DB column name (used as field_key).
  function logProfileChanges(
    customerId: string,
    columnMap: Record<string, string>,
    before: Record<string, unknown>,
    patch: Record<string, unknown>
  ) {
    if (!currentUser) return;
    const rows: { customer_id: string; changed_by: string; changed_by_name: string; field_key: string; old_value: string | null; new_value: string | null }[] = [];
    for (const [key, newRaw] of Object.entries(patch)) {
      const column = columnMap[key];
      if (!column) continue;
      const oldDisplay = resolveProfileFieldDisplay(key, before[key]);
      const newDisplay = resolveProfileFieldDisplay(key, newRaw === "" ? null : newRaw);
      if (oldDisplay === newDisplay) continue;
      rows.push({
        customer_id: customerId,
        changed_by: currentUser.id,
        changed_by_name: currentUser.name,
        field_key: column,
        old_value: oldDisplay || null,
        new_value: newDisplay || null,
      });
    }
    if (rows.length === 0) return;
    const supabase = createClient();
    supabase.from("customer_change_log").insert(rows).then(() => {});
    const now = new Date().toISOString();
    setChangeLog((prev) => [
      ...rows.map((r) => ({
        id: crypto.randomUUID(),
        customerId: r.customer_id,
        fieldKey: r.field_key,
        oldValue: r.old_value,
        newValue: r.new_value,
        changedByName: currentUser.name,
        changedByUserId: r.changed_by,
        time: formatTimestamp(now),
        createdAt: now,
      })),
      ...prev,
    ]);
  }

  // Records a slot being cleared out (direct admin/manager removal, or an
  // approved removal request) as its own customer_change_log row, so it
  // shows up in Change History same as any other profile edit.
  function logAssignmentRemoval(customerId: string, slot: 1 | 2 | 3, removedUserName: string, note?: string) {
    if (!currentUser) return;
    const column = slot === 1 ? "assigned_to" : slot === 2 ? "assigned_to_2" : "assigned_to_3";
    const row = {
      customer_id: customerId,
      changed_by: currentUser.id,
      changed_by_name: currentUser.name,
      field_key: column,
      old_value: removedUserName,
      new_value: note ? `Removed — ${note}` : "Removed",
    };
    const supabase = createClient();
    supabase.from("customer_change_log").insert(row).then(() => {});
    const now = new Date().toISOString();
    setChangeLog((prev) => [
      {
        id: crypto.randomUUID(),
        customerId: row.customer_id,
        fieldKey: row.field_key,
        oldValue: row.old_value,
        newValue: row.new_value,
        changedByName: currentUser.name,
        changedByUserId: row.changed_by,
        time: formatTimestamp(now),
        createdAt: now,
      },
      ...prev,
    ]);
  }

  // Permanently deletes a removed assignee's whole activity log for this
  // customer (admin, or a manager of the author's team, per the
  // activities_delete policies). A second team's manager is only allowed while
  // the author still holds that seat, so await this before clearing the seat.
  async function deleteAssigneeActivities(customerId: string, userId: string) {
    setActivities((prev) => prev.filter((a) => !(a.customerId === customerId && a.authorUserId === userId)));
    await createClient().from("activities").delete().eq("customer_id", customerId).eq("user_id", userId);
  }

  function updateCustomerProfile(customerId: string, patch: Partial<Omit<CustomerProfileInput, "remark">>) {
    const before = customers.find((c) => c.id === customerId);
    setCustomers((prev) => prev.map((c) => (c.id === customerId ? { ...c, ...patch } : c)));
    const columnMap: Record<string, string> = {
      sourceId: "source_id",
      areaId: "area_id",
      subAreaId: "sub_area_id",
      propertyTypeId: "property_type_id",
      purposeId: "purpose_id",
      businessIndustryId: "business_industry_id",
      businessCategoryId: "business_category_id",
      businessTypeId: "business_type_id",
      raceId: "race_id",
      languageId: "language_id",
      businessName: "business_name",
      firsttimeBranchId: "firsttime_branch_id",
      targetRaceId: "target_race_id",
      targetTypeId: "target_type_id",
      budgetMin: "budget_min",
      budgetMax: "budget_max",
      optionalPhone: "optional_phone",
    };
    const dbPatch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const column = columnMap[key];
      if (column) dbPatch[column] = value === "" ? null : value;
    }
    const supabase = createClient();
    supabase.from("customers").update(dbPatch).eq("id", customerId).then(() => {});
    if (before) logProfileChanges(customerId, columnMap, before as unknown as Record<string, unknown>, patch as Record<string, unknown>);
  }

  function updateCustomerRemark(customerId: string, remark: string) {
    const before = customers.find((c) => c.id === customerId);
    setCustomers((prev) => prev.map((c) => (c.id === customerId ? { ...c, remark } : c)));
    const supabase = createClient();
    supabase.from("customers").update({ remark: remark || null }).eq("id", customerId).then(() => {});
    if (before) logProfileChanges(customerId, { remark: "remark" }, before as unknown as Record<string, unknown>, { remark });
  }

  function updateCustomerIdentity(customerId: string, patch: { name?: string; phone?: string }) {
    const before = customers.find((c) => c.id === customerId);
    setCustomers((prev) => prev.map((c) => (c.id === customerId ? { ...c, ...patch } : c)));
    const dbPatch: Record<string, unknown> = {};
    if (patch.name !== undefined) dbPatch.name = patch.name;
    if (patch.phone !== undefined) dbPatch.phone = patch.phone || null;
    const supabase = createClient();
    supabase.from("customers").update(dbPatch).eq("id", customerId).then(() => {});
    if (before) logProfileChanges(customerId, { name: "name", phone: "phone" }, before as unknown as Record<string, unknown>, patch as Record<string, unknown>);
  }

  function addActivity(customerId: string, type: ActivityType, content: string, followUp: string) {
    if (!currentUser) return;
    const supabase = createClient();
    supabase
      .from("activities")
      .insert({ customer_id: customerId, user_id: currentUser.id, type, content, follow_up: followUp || null })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) {
          setActivities((prev) => [mapActivity(data, new Map(users.map((u) => [u.id, u]))), ...prev]);
          markBlastItemDoneForActivity(customerId);
        }
      });
  }

  // Logging any activity on a customer while it's still an open (unlocked,
  // not done, not expired) blast item for the current user flips that item
  // to Done too -- the alternate path to the remark box, per the
  // retargeting blasting design. No-op if there's no matching open item.
  function markBlastItemDoneForActivity(customerId: string) {
    if (!currentUser) return;
    const openItem = blastItems.find((i) => {
      if (i.customerId !== customerId || i.status !== "PENDING" || !i.unlockedAt) return false;
      const request = blastRequests.find((r) => r.id === i.blastRequestId);
      return request?.salespersonId === currentUser.id && request.status === "APPROVED";
    });
    if (!openItem) return;
    const now = new Date().toISOString();
    setBlastItems((prev) => prev.map((i) => (i.id === openItem.id ? { ...i, status: "DONE", doneAt: now } : i)));
    const supabase = createClient();
    supabase.from("blast_items").update({ status: "DONE", done_at: now }).eq("id", openItem.id).then(() => {});
  }

  // Editing a log entry re-dates it to now and bumps it to the top of the
  // log, same as a fresh entry — matches how salespeople expect an edited
  // note to read (the DB only allows the author to update their own row,
  // and only content/created_at — see activities_update + the column-lock
  // trigger in schema.sql).
  function updateActivity(activityId: string, content: string) {
    const now = new Date().toISOString();
    setActivities((prev) => {
      const entry = prev.find((a) => a.id === activityId);
      if (!entry) return prev;
      const updated: Activity = { ...entry, content, time: formatTimestamp(now), createdAt: now };
      return [updated, ...prev.filter((a) => a.id !== activityId)];
    });
    const supabase = createClient();
    supabase.from("activities").update({ content, created_at: now }).eq("id", activityId).then(() => {});
  }

  // Combined "Log" action for a Log-form submission by someone who occupies
  // a slot on this customer: always writes that slot's stage (the Log form
  // requires a stage pick before this can be called — see the detail
  // page), optionally logs an activity if content was entered, and
  // optionally records a deal_closures row if the picked stage needed an
  // amount. Reuses addActivity for the activity-insert half instead of
  // duplicating it.
  function logActivityAndStage(
    customerId: string,
    slot: 1 | 2 | 3,
    stageId: string,
    type: ActivityType,
    content: string,
    followUp: string,
    closedAmount?: number
  ) {
    if (!currentUser) return;
    const seat = customers.find((c) => c.id === customerId)?.assignments.find((s) => s.userId === currentUser.id);
    if (!seat) {
      alert("You no longer hold a seat on this customer.");
      return;
    }
    const stageChanged = seat.stageId !== stageId;
    setCustomerAssignments((prev) => prev.map((s) => (s.id === seat.id ? { ...s, stageId } : s)));
    const supabase = createClient();
    supabase.from("customer_assignments").update({ stage_id: stageId }).eq("id", seat.id).then(({ error }) => {
      if (error) seatWriteFailed(error.message);
    });
    // Log the transition (not a same-stage re-log) for duration reports —
    // "assign -> Appointment" and friends. See stage_events in schema.sql.
    if (stageChanged) {
      supabase
        .from("stage_events")
        .insert({ customer_id: customerId, user_id: currentUser.id, slot, stage_id: stageId })
        .select()
        .single()
        .then(({ data, error }) => {
          if (!error && data) setStageEvents((prev) => [mapStageEvent(data), ...prev]);
        });
    }
    if (content.trim()) {
      addActivity(customerId, type, content.trim(), followUp);
    }
    if (closedAmount !== undefined) {
      supabase
        .from("deal_closures")
        .insert({ customer_id: customerId, user_id: currentUser.id, slot, stage_id: stageId, amount: closedAmount })
        .select()
        .single()
        .then(({ data, error }) => {
          if (!error && data) {
            setDealClosures((prev) => [mapDealClosure(data), ...prev]);
          } else if (error) {
            alert("The closed amount could not be saved. Please re-enter it.");
          }
        });
    }
  }

  // Whoever occupies a slot requests their own removal from a customer —
  // does not touch the slot itself; only inserts a PENDING request an
  // ADMIN/MANAGER must approve (see resolveClientRemoval). Blocks a
  // second request while one is already pending from the same person.
  function requestClientRemoval(customerId: string, slot: 1 | 2 | 3, reasonId: string, note: string): { ok: boolean; error?: string } {
    if (!currentUser) return { ok: false, error: "Not signed in." };
    if (!note.trim()) return { ok: false, error: "A note is required." };
    const alreadyPending = removalRequests.some(
      (r) => r.customerId === customerId && r.requestedBy === currentUser.id && r.status === "PENDING"
    );
    if (alreadyPending) return { ok: false, error: "A removal request from you for this customer is already pending." };
    const supabase = createClient();
    supabase
      .from("removal_requests")
      .insert({ customer_id: customerId, slot, requested_by: currentUser.id, reason_id: reasonId, note: note.trim(), status: "PENDING" })
      .select()
      .single()
      .then(({ data, error }) => {
        if (error || !data) {
          // Don't swallow: a failed insert used to look like success to the salesperson.
          console.error("requestClientRemoval failed", error);
          alert(`Removal request was NOT submitted: ${error?.message ?? "unknown error"}. Please try again or tell your manager.`);
          return;
        }
        setRemovalRequests((prev) => [mapRemovalRequest(data), ...prev]);
      });
    return { ok: true };
  }

  // ADMIN/MANAGER approves or rejects a pending removal request. Approval
  // reuses the existing reassignCustomer(customerId, teamId, slot, null) to clear
  // the slot (assignee, pool, stage) — the customer record itself is
  // never touched or deleted. Rejection only updates the request's status.
  function resolveClientRemoval(requestId: string, approve: boolean) {
    if (!currentUser) return;
    const request = removalRequests.find((r) => r.id === requestId);
    if (!request) return;
    const status: RemovalRequestStatus = approve ? "APPROVED" : "REJECTED";
    const now = new Date().toISOString();
    setRemovalRequests((prev) =>
      prev.map((r) => (r.id === requestId ? { ...r, status, resolvedBy: currentUser.id, resolvedAt: now } : r))
    );
    const supabase = createClient();
    supabase
      .from("removal_requests")
      .update({ status, resolved_by: currentUser.id, resolved_at: now })
      .eq("id", requestId)
      .select("id")
      .then(({ data, error }) => {
        // RLS rejects silently (0 rows, no error) -- without this check the
        // request looked resolved here and came back as PENDING on reload
        if (error || !data?.length) {
          setRemovalRequests((prev) => prev.map((r) => (r.id === requestId ? request : r)));
          alert(`The removal request could NOT be ${approve ? "approved" : "rejected"}: ${error?.message ?? "you don't have permission to resolve it"}.`);
          return;
        }
        // the seat is cleared only after the status update has landed
        if (!approve) return;
        const seat = customers.find((x) => x.id === request.customerId)?.assignments.find((s) => s.userId === request.requestedBy);
        if (seat) {
          // log + delete before clearing: the RLS checks need the manager's team to still hold a seat
          const removedUser = users.find((u) => u.id === request.requestedBy);
          const reasonName = removalReasons.find((r) => r.id === request.reasonId)?.name;
          const logNote = [reasonName, request.note].filter(Boolean).join(": ");
          logAssignmentRemoval(request.customerId, seat.slot, removedUser?.name ?? "Unknown", logNote || undefined);
          deleteAssigneeActivities(request.customerId, request.requestedBy).then(() =>
            reassignCustomer(request.customerId, seat.teamId, seat.slot, null)
          );
        }
      });
  }

  // MANAGER requests a customer be deleted -- inserts a PENDING row only;
  // the actual delete happens when an ADMIN opens the customer's profile
  // and uses the existing Delete button (see deleteCustomer, which resolves
  // this same request to APPROVED as part of that call). Blocks a second
  // request while one is already pending for this customer. Snapshots the
  // name/business name now, since neither will be readable once the
  // customer is actually gone.
  function requestCustomerDelete(customerId: string): { ok: boolean; error?: string } {
    if (!currentUser) return { ok: false, error: "Not signed in." };
    const alreadyPending = customerDeleteRequests.some((r) => r.customerId === customerId && r.status === "PENDING");
    if (alreadyPending) return { ok: false, error: "A delete request for this customer is already pending." };
    const customer = customers.find((c) => c.id === customerId);
    if (!customer) return { ok: false, error: "Customer not found." };
    const supabase = createClient();
    supabase
      .from("customer_delete_requests")
      .insert({
        customer_id: customerId,
        customer_name: customer.name,
        business_name: customer.businessName || null,
        requested_by: currentUser.id,
        status: "PENDING",
      })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setCustomerDeleteRequests((prev) => [mapCustomerDeleteRequest(data), ...prev]);
        else if (error) alert(`The delete request was NOT submitted: ${error.message}`);
      });
    return { ok: true };
  }

  // ADMIN-only: turns down a pending delete request without touching the
  // customer. Approval isn't a symmetric function here -- it's just using
  // the existing Delete button on the customer's profile (deleteCustomer
  // resolves the matching request itself).
  function rejectCustomerDeleteRequest(requestId: string) {
    if (!currentUser) return;
    const now = new Date().toISOString();
    setCustomerDeleteRequests((prev) =>
      prev.map((r) => (r.id === requestId ? { ...r, status: "REJECTED", resolvedBy: currentUser.id, resolvedAt: now } : r))
    );
    const supabase = createClient();
    supabase
      .from("customer_delete_requests")
      .update({ status: "REJECTED", resolved_by: currentUser.id, resolved_at: now })
      .eq("id", requestId)
      .then(() => {});
  }

  // Manager's "add a row per team member" submit -- rows with no
  // salespersonId picked are simply skipped (a member who doesn't need
  // blasting this week is left off, not submitted as an empty ask).
  function submitBlastRequests(rows: { salespersonId: string; businessNameKeyword: string; areaId: string | null; subAreaId: string | null; businessIndustryId: string | null; businessCategoryId: string | null; businessTypeId: string | null; createdFrom: string | null; createdTo: string | null }[]) {
    if (!currentUser) return;
    const supabase = createClient();
    for (const row of rows) {
      if (!row.salespersonId) continue;
      supabase
        .from("blast_requests")
        .insert({
          requested_by: currentUser.id,
          salesperson_id: row.salespersonId,
          business_name_keyword: row.businessNameKeyword.trim() || null,
          area_id: row.areaId,
          sub_area_id: row.subAreaId,
          business_industry_id: row.businessIndustryId,
          business_category_id: row.businessCategoryId,
          business_type_id: row.businessTypeId,
          created_from: row.createdFrom,
          created_to: row.createdTo,
          status: "PENDING",
        })
        .select()
        .single()
        .then(({ data, error }) => {
          if (!error && data) setBlastRequests((prev) => [mapBlastRequest(data), ...prev]);
        });
    }
  }

  // Admin approves (drawing + batching the sample right away) or rejects a
  // pending blast request. Draw order and batch size come from
  // lib/blasting.ts so the same rules the sweep uses later stay in one
  // place.
  function resolveBlastRequest(requestId: string, decision: { approve: true; approvedTotal: number; lockedExpiryDays: number } | { approve: false }) {
    if (!currentUser) return;
    const request = blastRequests.find((r) => r.id === requestId);
    if (!request) return;
    const now = new Date().toISOString();
    const supabase = createClient();

    if (!decision.approve) {
      setBlastRequests((prev) =>
        prev.map((r) => (r.id === requestId ? { ...r, status: "REJECTED", resolvedBy: currentUser.id, resolvedAt: now } : r))
      );
      supabase
        .from("blast_requests")
        .update({ status: "REJECTED", resolved_by: currentUser.id, resolved_at: now })
        .eq("id", requestId)
        .then(() => {});
      return;
    }

    const sample = sampleForApproval(customers, request, decision.approvedTotal);
    const batches = splitIntoBatches(sample.map((c) => c.id));

    setBlastRequests((prev) =>
      prev.map((r) =>
        r.id === requestId
          ? { ...r, status: "APPROVED", approvedTotal: decision.approvedTotal, lockedExpiryDays: decision.lockedExpiryDays, resolvedBy: currentUser.id, resolvedAt: now }
          : r
      )
    );
    supabase
      .from("blast_requests")
      .update({
        status: "APPROVED",
        approved_total: decision.approvedTotal,
        locked_expiry_days: decision.lockedExpiryDays,
        resolved_by: currentUser.id,
        resolved_at: now,
      })
      .eq("id", requestId)
      .then(() => {});

    const rows = batches.flatMap((batch, batchIdx) =>
      batch.map((customerId) => ({
        blast_request_id: requestId,
        customer_id: customerId,
        batch_index: batchIdx + 1,
        unlocked_at: batchIdx === 0 ? now : null,
        status: "PENDING",
      }))
    );
    if (rows.length === 0) return;
    supabase
      .from("blast_items")
      .insert(rows)
      .select()
      .then(({ data, error }) => {
        if (!error && data) setBlastItems((prev) => [...prev, ...data.map(mapBlastItem)]);
      });
  }

  // The salesperson's remark-box path to marking a blast item Done (the
  // other path is markBlastItemDoneForActivity below addActivity, via
  // logging an activity on the customer's profile).
  function markBlastItemDone(itemId: string, remark: string) {
    const now = new Date().toISOString();
    setBlastItems((prev) => prev.map((i) => (i.id === itemId ? { ...i, status: "DONE", remark, doneAt: now } : i)));
    const supabase = createClient();
    supabase.from("blast_items").update({ status: "DONE", remark, done_at: now }).eq("id", itemId).then(() => {});
  }

  // Salesperson hides one item from their own blasting list -- no undo, so
  // this just reuses "EXPIRED": every place that renders the list or counts
  // the nav badge already filters status !== "EXPIRED" (see
  // visibleBlastItemsFor / BlastingListBrowser), so it disappears everywhere
  // for free.
  function dismissBlastItem(itemId: string) {
    setBlastItems((prev) => prev.map((i) => (i.id === itemId ? { ...i, status: "EXPIRED" } : i)));
    const supabase = createClient();
    supabase.from("blast_items").update({ status: "EXPIRED" }).eq("id", itemId).then(() => {});
  }

  // Salesperson batches up several responded-to customers and asks their
  // manager to assign them back. One row, array of customer ids -- the
  // manager approves/rejects the whole batch at once.
  function requestBlastClaim(customerIds: string[]) {
    if (!currentUser || customerIds.length === 0) return;
    const supabase = createClient();
    supabase
      .from("blast_claim_requests")
      .insert({ requested_by: currentUser.id, customer_ids: customerIds, status: "PENDING" })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setBlastClaimRequests((prev) => [mapBlastClaimRequest(data), ...prev]);
      });
  }

  // Always the requester's own manager, regardless of which area/team the
  // customer itself belongs to -- deliberate exception to normal
  // area-scoping, per the design spec. Approval reuses reassignCustomer
  // into the requester's first empty slot; a customer that can't be
  // assigned (no empty slot, pool limit) is reported and skipped without
  // blocking the rest of the batch.
  function resolveBlastClaim(requestId: string, approve: boolean) {
    if (!currentUser) return;
    const request = blastClaimRequests.find((r) => r.id === requestId);
    if (!request) return;
    const status: BlastClaimRequestStatus = approve ? "APPROVED" : "REJECTED";
    const now = new Date().toISOString();
    setBlastClaimRequests((prev) =>
      prev.map((r) => (r.id === requestId ? { ...r, status, resolvedBy: currentUser.id, resolvedAt: now } : r))
    );
    const supabase = createClient();
    supabase
      .from("blast_claim_requests")
      .update({ status, resolved_by: currentUser.id, resolved_at: now })
      .eq("id", requestId)
      .then(() => {});
    if (!approve) return;

    const errors: string[] = [];
    const requesterTeamId = users.find((u) => u.id === request.requestedBy)?.teamId;
    for (const customerId of request.customerIds) {
      const customer = customers.find((c) => c.id === customerId);
      if (!customer) {
        errors.push("A claimed customer could not be found.");
        continue;
      }
      if (!requesterTeamId) {
        errors.push(`${customer.name}: the requester has no team.`);
        continue;
      }
      const taken = new Set(customer.assignments.filter((s) => s.teamId === requesterTeamId).map((s) => s.slot));
      const emptySlot = ([1, 2, 3] as const).find((n) => !taken.has(n));
      if (!emptySlot) {
        errors.push(`${customer.name}: no empty assignee slot.`);
        continue;
      }
      const result = reassignCustomer(customerId, requesterTeamId, emptySlot, request.requestedBy);
      if (!result.ok) errors.push(`${customer.name}: ${result.error}`);
    }
    if (errors.length > 0) {
      alert(`Some customers could not be assigned:\n${errors.join("\n")}`);
    }
  }

  function addTask(customerId: string, title: string, due: string) {
    if (!currentUser) return;
    const supabase = createClient();
    supabase
      .from("tasks")
      .insert({ customer_id: customerId, user_id: currentUser.id, title, due: due || null, done: false })
      .select()
      .single()
      .then(({ data, error }) => {
        if (!error && data) setTasks((prev) => [...prev, mapTask(data)]);
        else if (error) alert(`The task could not be saved: ${error.message}`);
      });
  }

  function toggleTaskDone(taskId: string) {
    const target = tasks.find((t) => t.id === taskId);
    if (!target) return;
    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, done: !t.done } : t)));
    const supabase = createClient();
    supabase.from("tasks").update({ done: !target.done }).eq("id", taskId).then(() => {});
  }

  function updateProfileName(name: string) {
    if (!currentUserId) return;
    setUsers((prev) => prev.map((u) => (u.id === currentUserId ? { ...u, name } : u)));
    const supabase = createClient();
    supabase.from("profiles").update({ name }).eq("id", currentUserId).then(() => {});
  }

  async function updatePassword(current: string, next: string) {
    if (!currentUser) return { ok: false, error: "Not signed in." };
    const supabase = createClient();
    const { error: verifyError } = await supabase.auth.signInWithPassword({ email: currentUser.email, password: current });
    if (verifyError) {
      return { ok: false, error: "Check your current password." };
    }
    const { error } = await supabase.auth.updateUser({ password: next });
    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true };
  }

  const value: Store = {
    users,
    teams,
    areas,
    subAreas,
    businessTagIndustries,
    businessTagCategories,
    businessTagTypes,
    leadSources,
    propertyTypes,
    purposes,
    languages,
    firsttimeBranchTypes,
    races,
    targetRaces,
    targetTypes,
    fieldRequirements,
    stages,
    customers,
    activities,
    changeLog,
    dealClosures,
    salesTargets,
    assignmentEvents,
    stageEvents,
    removalReasons,
    removalRequests,
    customerDeleteRequests,
    blastRequests,
    blastItems,
    blastClaimRequests,
    tasks,
    currentUser,
    initialized,
    login,
    logout,
    visibleCustomers,
    addCustomer,
    addUser,
    updateUser,
    updateUserRole,
    updateUserTeam,
    setParttimeTeam,
    updateUserPoolLimit,
    updateUserAutoAssign,
    deleteUser,
    resetUserPassword,
    addTeam,
    updateTeam,
    deleteTeam,
    addArea,
    updateArea,
    updateTeamAutoAssign,
    deleteArea,
    addSubArea,
    updateSubArea,
    deleteSubArea,
    previewAreaCsv,
    confirmAreaCsvImport,
    addBusinessTagIndustry,
    updateBusinessTagIndustry,
    deleteBusinessTagIndustry,
    addBusinessTagCategory,
    updateBusinessTagCategory,
    deleteBusinessTagCategory,
    addBusinessTagType,
    updateBusinessTagType,
    deleteBusinessTagType,
    addLeadSource,
    updateLeadSource,
    deleteLeadSource,
    addPropertyType,
    updatePropertyType,
    deletePropertyType,
    addPurpose,
    updatePurpose,
    deletePurpose,
    addLanguage,
    updateLanguage,
    deleteLanguage,
    addFirsttimeBranchType,
    updateFirsttimeBranchType,
    deleteFirsttimeBranchType,
    addRace,
    updateRace,
    deleteRace,
    addTargetRace,
    updateTargetRace,
    deleteTargetRace,
    addTargetType,
    updateTargetType,
    deleteTargetType,
    addRemovalReason,
    updateRemovalReason,
    deleteRemovalReason,
    updateFieldRequirement,
    previewBusinessTagCsv,
    confirmBusinessTagCsvImport,
    addStage,
    renameStage,
    moveStage,
    reorderList,
    deleteStage,
    updateStageRequiresAmount,
    updateStageExcludeFromAutoAssign,
    upsertSalesTarget,
    reassignCustomer,
    logAssignmentRemoval,
    deleteAssigneeActivities,
    togglePool,
    deleteCustomer,
    updateCustomerProfile,
    updateCustomerIdentity,
    updateCustomerRemark,
    addActivity,
    updateActivity,
    logActivityAndStage,
    requestClientRemoval,
    resolveClientRemoval,
    requestCustomerDelete,
    rejectCustomerDeleteRequest,
    submitBlastRequests,
    resolveBlastRequest,
    markBlastItemDone,
    dismissBlastItem,
    requestBlastClaim,
    resolveBlastClaim,
    addTask,
    toggleTaskDone,
    updateProfileName,
    updatePassword,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used within StoreProvider");
  return ctx;
}
