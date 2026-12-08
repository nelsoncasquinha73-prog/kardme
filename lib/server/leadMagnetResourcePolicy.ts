import { hasConfiguredResource } from '@/lib/crm/leadMagnetDelivery'

export const resourceBucket = 'lead-magnet-resources'

export function needsResourceConfirmation(magnet: { magnet_type: string; file_url?: string | null; resource_delivery_mode?: string | null }) {
  return hasConfiguredResource(magnet) &&
    Boolean(magnet.resource_delivery_mode || magnet.file_url?.trim().startsWith('private://'))
}
