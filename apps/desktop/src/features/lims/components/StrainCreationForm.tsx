import { RegistryMetadataField, parseMetadataField } from './RegistryMetadataField';
import { assertLimsTemporalEdits } from '@waypoint/scientific-artifacts/shared/lims-temporal';
import { toUserMessage, userMessage } from '@waypoint/user-messages';
import { Button, TextField } from '../../../components/ui';
import { useEffect, useMemo, useState } from 'react';
import { WorkspaceFolderPicker } from '../../../components/WorkspaceFolderPicker';
import { findContainingPathBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import {
  LIMS_BUILTIN_ENTITY_SCHEMAS,
  type LimsSchemaDefinitionView,
} from '@waypoint/scientific-artifacts/shared/lims';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { getLimsSchemas } from '../operations';
import type { RecordEntityArtifactInput } from '../record-entity-artifact';

interface StrainCreationFormProps {
  workspaceRoot: string;
  initialSaveDir: string;
  onSave: (input: RecordEntityArtifactInput) => Promise<void>;
  onCancel: () => void;
}

const LABEL_CLASS = 'block text-sm font-medium text-fg';

function builtinStrainSchema(): LimsSchemaDefinitionView {
  const strain = LIMS_BUILTIN_ENTITY_SCHEMAS.find((schema) => schema.name === 'strain');
  if (!strain) throw new Error('The built-in strain schema is missing.');
  return {
    schemaId: 'builtin:strain',
    currentRevisionId: 'schema-entity-strain-v1',
    entityKind: strain.name,
    baseKind: 'strain',
    displayName: strain.displayName,
    description: strain.description,
    version: 1,
    builtin: true,
    fields: strain.fields.map((field) => ({ ...field })),
  };
}

export function StrainCreationForm({
  workspaceRoot,
  initialSaveDir,
  onSave,
  onCancel,
}: StrainCreationFormProps) {
  const [schema, setSchema] = useState<LimsSchemaDefinitionView>(builtinStrainSchema);
  const [name, setName] = useState('');
  const [creationId] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [destinationDir, setDestinationDir] = useState(initialSaveDir);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workspaceFolders = useWorkspaceStore((state) => state.folders);
  const roots = useMemo(() => {
    const mounted = workspaceFolders.map((folder) => ({ path: folder.path, name: folder.name }));
    if (mounted.length === 0) {
      mounted.push({
        path: workspaceRoot,
        name: workspaceRoot.split(/[\\/]/).filter(Boolean).pop() ?? workspaceRoot,
      });
    }
    return mounted;
  }, [workspaceFolders, workspaceRoot]);

  useEffect(() => {
    let active = true;
    getLimsSchemas()
      .then((schemas) => {
        const live = schemas.find((candidate) => candidate.entityKind === 'strain');
        if (active && live) setSchema(live);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const requiredFields = schema.fields.filter((field) => field.required);
  const optionalFields = schema.fields.filter((field) => !field.required);
  const canSave =
    name.trim().length > 0 &&
    requiredFields.every((field) => String(values[field.key] ?? '').trim().length > 0) &&
    !saving;

  const save = async () => {
    if (!canSave) return;
    const owner = findContainingPathBoundary(roots, destinationDir);
    if (!owner) {
      setError(userMessage('failure.choose-a-folder-inside-an-open-project'));
      return;
    }
    const fields = Object.fromEntries(
      schema.fields
        .map((field) => [field.key, parseMetadataField(field, values[field.key] ?? '')] as const)
        .filter(([, value]) => value !== undefined)
    );
    setSaving(true);
    setError(null);
    try {
      assertLimsTemporalEdits(fields, schema.fields);
      await onSave({
        id: creationId,
        kind: 'strain',
        name: name.trim(),
        fields,
        workspaceRoot: owner.path,
        destinationDir,
      });
    } catch (saveError) {
      setError(toUserMessage(saveError, 'failure.could-not-create-the-strain'));
      setSaving(false);
    }
  };

  return (
    <form
      data-testid="strain-creation-form"
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div className="space-y-2">
          <label className={LABEL_CLASS} htmlFor="strain-create-name">
            Name <span className="text-error">*</span>
          </label>
          <TextField
            id="strain-create-name"
            data-testid="strain-name-input"
            autoFocus
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>

        {requiredFields.map((field) => (
          <RegistryMetadataField
            prefix="strain"
            key={field.key}
            field={field}
            value={values[field.key] ?? ''}
            onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))}
          />
        ))}

        {optionalFields.length > 0 && (
          <details className="border-t border-border pt-3">
            <summary className="cursor-pointer select-none text-sm font-medium text-fg">
              More details
            </summary>
            <div className="mt-3 space-y-3">
              {optionalFields.map((field) => (
                <RegistryMetadataField
                  prefix="strain"
                  key={field.key}
                  field={field}
                  value={values[field.key] ?? ''}
                  onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))}
                />
              ))}
            </div>
          </details>
        )}

        <div>
          <div className={LABEL_CLASS}>Save location</div>
          <div className="mt-1">
            <WorkspaceFolderPicker
              roots={roots}
              initialDir={initialSaveDir}
              selectedDir={destinationDir}
              onSelectFolder={setDestinationDir}
              idPrefix="strain-picker"
              containerTestId="strain-save-location-picker"
            />
          </div>
        </div>

        {error && (
          <div data-testid="strain-form-error" role="alert" className="text-sm text-error">
            {toUserMessage(error, 'operation.failed')}
          </div>
        )}
      </div>

      <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
        <Button type="button" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canSave} variant="primary">
          {saving ? 'Creating…' : 'Create strain'}
        </Button>
      </div>
    </form>
  );
}
