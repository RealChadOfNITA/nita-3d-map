export const SOS_NEARBY_RADIUS_M = 500;

export interface EmergencyContact {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly phone: string | null;
}

const secPhone = (import.meta.env.VITE_NITA_SECURITY_PHONE as string | undefined)?.trim() || null;
const healthPhone = (import.meta.env.VITE_NITA_HEALTH_PHONE as string | undefined)?.trim() || null;

export const EMERGENCY_CONTACTS: readonly EmergencyContact[] = [
  {
    id: "india_112",
    label: "National Emergency — 112",
    subtitle: "Police, Ambulance & Fire (24×7)",
    phone: "112",
  },
  {
    id: "nita_security",
    label: "NITA Campus Security",
    subtitle: secPhone ? secPhone : "Set VITE_NITA_SECURITY_PHONE in .env",
    phone: secPhone,
  },
  {
    id: "nita_health",
    label: "NITA Health Centre",
    subtitle: healthPhone ? healthPhone : "Set VITE_NITA_HEALTH_PHONE in .env",
    phone: healthPhone,
  },
];
