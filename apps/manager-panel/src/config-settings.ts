/**
 * Why this text is not a configuration file, or null when it could be one.
 *
 * The same two checks the manager makes before it writes - it parses, and it
 * is a mapping at the top - made here first, so a typo is pointed out in the
 * editor it was made in instead of after the editor has closed. The parser is
 * fetched the first time it is needed; nobody who never opens the editor
 * downloads it.
 *
 * `detail` is the parser's own account, with the line and column, and empty
 * where it has none to give.
 */
export async function yamlProblem(raw: string): Promise<{ readonly detail: string } | null> {
  const { parseDocument, isMap } = await import('yaml');
  const document = parseDocument(raw, { prettyErrors: true });
  const [first] = document.errors;
  if (first) return { detail: first.message };
  if (!isMap(document.contents)) return { detail: '' };
  return null;
}
