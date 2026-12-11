'use client';

import { UI_COMPACT_FIELD_LABEL_CLASS } from '../../../../../components/ui/styles';

import { MenuNativeSelect } from '@waypoint/ui-components';

import type { StructureComplexMember } from '../types';
import { structureMemberOptionLabel } from '../utils/structureMemberLabels';

interface StructureFocusSelectProps {
  members: StructureComplexMember[];
  activeMemberId: string;
  onFocusMemberChange: (memberId: string) => void;
}

export function StructureFocusSelect({
  members,
  activeMemberId,
  onFocusMemberChange,
}: StructureFocusSelectProps) {
  return (
    <div className="flex flex-col gap-1">
      <span className={UI_COMPACT_FIELD_LABEL_CLASS}>Focus</span>
      <MenuNativeSelect
        aria-label="Focused structure member"
        value={activeMemberId}
        onChange={(e) => onFocusMemberChange(e.target.value)}
        data-testid="structure-focus-select"
      >
        {members.map((member) => (
          <option key={member.memberId} value={member.memberId}>
            {structureMemberOptionLabel(member)}
          </option>
        ))}
      </MenuNativeSelect>
    </div>
  );
}
