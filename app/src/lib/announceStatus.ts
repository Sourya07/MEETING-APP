import { colors } from './theme';

export const STATUS_LABEL: Record<string, { label: string; color: string; icon: any }> = {
  sent: { label: 'Sent', color: colors.green, icon: 'checkmark-circle' },
  sending: { label: 'Sending…', color: colors.accentBright, icon: 'paper-plane' },
  scheduled: { label: 'Scheduled', color: colors.accentBright, icon: 'time' },
  pending_approval: { label: 'Waiting for approval', color: colors.amber, icon: 'shield-half' },
  rejected: { label: 'Rejected', color: colors.red, icon: 'close-circle' },
  failed: { label: 'Failed', color: colors.red, icon: 'alert-circle' },
  cancelled: { label: 'Cancelled', color: colors.textMute, icon: 'ban' },
};
