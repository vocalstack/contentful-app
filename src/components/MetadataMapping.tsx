import { Accordion, Box, Button, Checkbox, Flex, FormControl, Select, Text, TextInput } from '@contentful/f36-components'
import { useState } from 'react'

import type { FieldDef } from '../audio.js'
import type { ContentTypeSetting } from '../types.js'

import { isMetaSourceField, isTagSourceField } from '../config.js'
import { CUSTOM_PREFIX, isCustomKey, SYSTEM_KEYS, SYSTEM_LABELS } from '../metadata.js'

const ENTRY_ID = '__entry'

type Props = {
  fields: FieldDef[]
  onChange: (patch: Partial<ContentTypeSetting>) => void
  setting: ContentTypeSetting
}

/** Which entry fields become VocalStack metadata and tags, for one content type. */
export const MetadataMapping: React.FC<Props> = ({ fields, onChange, setting }) => {
  const metadata = setting.metadata ?? {}
  const sources = fields.filter(isMetaSourceField)
  const [custom, setCustom] = useState<{ fieldId: string; key: string }[]>(() =>
    Object.entries(metadata)
      .filter(([k]) => k.startsWith(CUSTOM_PREFIX))
      .map(([k, fieldId]) => ({ fieldId, key: k.slice(CUSTOM_PREFIX.length) })),
  )

  const system = Object.fromEntries(Object.entries(metadata).filter(([k]) => !k.startsWith(CUSTOM_PREFIX)))
  const save = (nextSystem: Record<string, string>, rows = custom) =>
    onChange({ metadata: { ...nextSystem, ...Object.fromEntries(rows.filter((r) => r.key && r.fieldId).map((r) => [`${CUSTOM_PREFIX}${r.key}`, r.fieldId])) } })
  const setSystem = (key: string, fieldId: string) => {
    const next = { ...system }
    if (fieldId) next[key] = fieldId
    else delete next[key]
    save(next)
  }
  const setRows = (rows: typeof custom) => {
    setCustom(rows)
    save(system, rows)
  }
  const fieldOptions = sources.map((f) => (
    <Select.Option key={f.id} value={f.id}>
      {f.name}
    </Select.Option>
  ))

  return (
    <Accordion style={{ marginTop: 8 }}>
      <Accordion.Item title="Metadata and tags">
        <Text as="p" fontColor="gray600" fontSize="fontSizeS" marginBottom="spacingS">
          Sent to VocalStack with the transcription, and again whenever these fields change.
        </Text>
        <Box style={{ display: 'grid', gap: 8, gridTemplateColumns: '1fr 1fr' }}>
          {SYSTEM_KEYS.map((key) => (
            <FormControl key={key} marginBottom="none">
              <FormControl.Label>{SYSTEM_LABELS[key]}</FormControl.Label>
              {key === 'externalId' ? (
                <Select
                  aria-label={SYSTEM_LABELS[key]}
                  onChange={(e) => {
                    const v = e.target.value
                    const next = { ...system }
                    if (v && v !== ENTRY_ID) next.externalId = v
                    else delete next.externalId
                    onChange({ externalIdFromEntry: v !== '', metadata: { ...next, ...Object.fromEntries(custom.filter((r) => r.key && r.fieldId).map((r) => [`${CUSTOM_PREFIX}${r.key}`, r.fieldId])) } })
                  }}
                  value={system.externalId ?? (setting.externalIdFromEntry === false ? '' : ENTRY_ID)}
                >
                  <Select.Option value={ENTRY_ID}>Entry id</Select.Option>
                  <Select.Option value="">None</Select.Option>
                  {fieldOptions}
                </Select>
              ) : (
                <Select aria-label={SYSTEM_LABELS[key]} onChange={(e) => setSystem(key, e.target.value)} value={system[key] ?? ''}>
                  <Select.Option value="">None</Select.Option>
                  {fieldOptions}
                </Select>
              )}
            </FormControl>
          ))}
        </Box>

        <Text as="p" fontWeight="fontWeightDemiBold" marginBottom="spacingXs" marginTop="spacingM">
          Custom fields
        </Text>
        {custom.map((row, i) => (
          <Flex alignItems="flex-start" gap="spacingXs" key={i} marginBottom="spacingXs">
            <FormControl isInvalid={Boolean(row.key) && !isCustomKey(row.key)} marginBottom="none" style={{ flex: 1 }}>
              <TextInput aria-label="VocalStack field key" onChange={(e) => setRows(custom.map((r, j) => (j === i ? { ...r, key: e.target.value.trim() } : r)))} placeholder="sermonSeries" value={row.key} />
              {row.key && !isCustomKey(row.key) && <FormControl.ValidationMessage>Letters, digits and _, starting with a letter.</FormControl.ValidationMessage>}
            </FormControl>
            <Select aria-label="Entry field" onChange={(e) => setRows(custom.map((r, j) => (j === i ? { ...r, fieldId: e.target.value } : r)))} style={{ flex: 1 }} value={row.fieldId}>
              <Select.Option value="">Pick a field</Select.Option>
              {fieldOptions}
            </Select>
            <Button onClick={() => setRows(custom.filter((_, j) => j !== i))} size="small" variant="transparent">
              Remove
            </Button>
          </Flex>
        ))}
        <Button onClick={() => setCustom([...custom, { fieldId: '', key: '' }])} size="small" variant="secondary">
          Add custom field
        </Button>
        <Text as="p" fontColor="gray600" fontSize="fontSizeS" marginTop="spacingXs">
          A key the VocalStack workspace has no field for yet makes one.
        </Text>

        <Text as="p" fontWeight="fontWeightDemiBold" marginBottom="spacingXs" marginTop="spacingM">
          Tags
        </Text>
        <FormControl marginBottom="spacingXs">
          <FormControl.Label>Tags field</FormControl.Label>
          <Select onChange={(e) => onChange({ tagsField: e.target.value || undefined })} value={setting.tagsField ?? ''}>
            <Select.Option value="">None</Select.Option>
            {fields.filter(isTagSourceField).map((f) => (
              <Select.Option key={f.id} value={f.id}>
                {f.name}
              </Select.Option>
            ))}
          </Select>
        </FormControl>
        <Checkbox isChecked={Boolean(setting.entryTags)} onChange={(e) => onChange({ entryTags: e.target.checked })}>
          The entry's Contentful tags
        </Checkbox>
      </Accordion.Item>
    </Accordion>
  )
}
