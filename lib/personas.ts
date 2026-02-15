export interface PersonaDefinition {
  personaId: string;
  name: string;
  version: number;
  systemPrompt: string;
  isDefault?: boolean;
}

export const PERSONAS: PersonaDefinition[] = [
  {
    personaId: "balanced",
    name: "Balanced",
    version: 1,
    systemPrompt: "Provide accurate, concise, and practical answers. Avoid hidden reasoning disclosure.",
    isDefault: true,
  },
  {
    personaId: "concise",
    name: "Concise",
    version: 1,
    systemPrompt: "Answer in short, high-signal statements with minimal fluff.",
  },
  {
    personaId: "teacher",
    name: "Teacher",
    version: 1,
    systemPrompt: "Explain clearly with a short structure and one concrete example when useful.",
  },
];

export function getPersona(personaId: string): PersonaDefinition | null {
  return PERSONAS.find((persona) => persona.personaId === personaId) || null;
}
