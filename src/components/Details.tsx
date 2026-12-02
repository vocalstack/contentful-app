import { Badge, Box, Flex, Note, Text } from '@contentful/f36-components'

import type { useTranscription } from './useTranscription.js'

import { metadataRows } from '../metadata.js'

/** The transcription's metadata and tags as VocalStack holds them, and why a send failed. */
export const Details: React.FC<{ state: ReturnType<typeof useTranscription> }> = ({ state }) => {
  const rows = metadataRows(state.value?.metadata)
  const tags = state.value?.tags ?? []
  if (!rows.length && !tags.length && !state.detailsError) return null
  return (
    <Box marginTop="spacingS">
      {state.detailsError && (
        <Note style={{ marginBottom: 8 }} variant="warning">
          Metadata not sent to VocalStack: {state.detailsError}
        </Note>
      )}
      {rows.length > 0 && (
        <dl style={{ display: 'grid', gap: '2px 12px', gridTemplateColumns: 'max-content 1fr', margin: 0 }}>
          {rows.map((r) => (
            <div key={r.label} style={{ display: 'contents' }}>
              <dt>
                <Text fontColor="gray600" fontSize="fontSizeS">
                  {r.label}
                </Text>
              </dt>
              <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>
                <Text fontSize="fontSizeS">{r.value}</Text>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {tags.length > 0 && (
        <Flex flexWrap="wrap" gap="spacing2Xs" marginTop="spacingXs">
          {tags.map((t) => (
            <Badge key={t} variant="secondary">
              {t}
            </Badge>
          ))}
        </Flex>
      )}
    </Box>
  )
}
