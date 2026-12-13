/** Mirrors IMAGE_GENERATION_LIMITS in packages/core (the server checks them again); kept here so client code does not pull in core. */
export const IMAGE_GENERATION_LIMITS = { maxPromptChars: 2000 } as const;
