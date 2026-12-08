export const resourceBucket = 'lead-magnet-resources'

export function needsResourceConfirmation(magnet: { magnet_type: string; file_url?: string | null; resource_delivery_mode?: string | null }) {
  return Boolean(magnet.file_url?.trim()) &&
    Boolean(magnet.resource_delivery_mode || magnet.file_url?.startsWith('private://')) &&
    !['webinar', 'event', 'discount', 'wheel', 'raffle'].includes(magnet.magnet_type)
}
