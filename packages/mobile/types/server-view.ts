/**
 * Stands in for the server's own module when the phone's types are checked:
 * shared domain files name this type, and the server is not part of the phone.
 */
export type PublicCodexSession = Readonly<Record<string, unknown>>;
