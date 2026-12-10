"use client";

import { useState } from "react";
import { useStore, ReorderTable } from "@/lib/store";
import AdminTabs from "@/components/AdminTabs";
import LookupListEditor from "@/components/LookupListEditor";

const LISTS = [
  "Source",
  "Property Type",
  "Purpose",
  "Language",
  "Firsttime/Branch",
  "Race",
  "Target Race",
  "Target Type",
  "Removal Reason",
] as const;

type ListName = (typeof LISTS)[number];

export default function AdminProfileListsPage() {
  const {
    leadSources,
    propertyTypes,
    purposes,
    languages,
    firsttimeBranchTypes,
    races,
    targetRaces,
    targetTypes,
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
    removalReasons,
    addRemovalReason,
    updateRemovalReason,
    deleteRemovalReason,
    reorderList,
  } = useStore();

  const [selected, setSelected] = useState<ListName>("Source");

  const config: Record<ListName, { items: { id: string; name: string }[]; onAdd: (name: string) => void; onUpdate: (id: string, name: string) => void; onDelete: (id: string) => void; table: ReorderTable }> = {
    Source: { items: leadSources, onAdd: addLeadSource, onUpdate: updateLeadSource, onDelete: deleteLeadSource, table: "lead_sources" },
    "Property Type": { items: propertyTypes, onAdd: addPropertyType, onUpdate: updatePropertyType, onDelete: deletePropertyType, table: "property_types" },
    Purpose: { items: purposes, onAdd: addPurpose, onUpdate: updatePurpose, onDelete: deletePurpose, table: "purposes" },
    Language: { items: languages, onAdd: addLanguage, onUpdate: updateLanguage, onDelete: deleteLanguage, table: "languages" },
    "Firsttime/Branch": { items: firsttimeBranchTypes, onAdd: addFirsttimeBranchType, onUpdate: updateFirsttimeBranchType, onDelete: deleteFirsttimeBranchType, table: "firsttime_branch_types" },
    Race: { items: races, onAdd: addRace, onUpdate: updateRace, onDelete: deleteRace, table: "races" },
    "Target Race": { items: targetRaces, onAdd: addTargetRace, onUpdate: updateTargetRace, onDelete: deleteTargetRace, table: "target_races" },
    "Target Type": { items: targetTypes, onAdd: addTargetType, onUpdate: updateTargetType, onDelete: deleteTargetType, table: "target_types" },
    "Removal Reason": { items: removalReasons, onAdd: addRemovalReason, onUpdate: updateRemovalReason, onDelete: deleteRemovalReason, table: "removal_reasons" },
  };

  const active = config[selected];

  return (
    <div style={{ padding: "28px 32px" }}>
      <AdminTabs />
      <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 20 }}>Admin — Profile Lists</div>
      <div className="sidebar-detail-grid">
        <div className="card" style={{ padding: 8 }}>
          {LISTS.map((name) => (
            <div
              key={name}
              onClick={() => setSelected(name)}
              style={{
                padding: "10px 14px",
                borderRadius: 8,
                fontSize: 13.5,
                fontWeight: 500,
                cursor: "pointer",
                background: selected === name ? "#eef0ff" : "transparent",
                color: selected === name ? "#4046c9" : "#20222b",
              }}
            >
              {name}
            </div>
          ))}
        </div>
        <LookupListEditor title={selected} items={active.items} onAdd={active.onAdd} onUpdate={active.onUpdate} onDelete={active.onDelete} onReorder={(ids) => reorderList(active.table, ids)} />
      </div>
    </div>
  );
}
