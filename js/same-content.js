// Q1: draft files with identical bytes take one Use-for row. The first file (or the saved original with the same checksum) is kept.
// A dropped copy's explicit role moves to the kept row when that row has no choice; otherwise the kept row keeps its own role and the note says so.
// Pure logic: app.js supplies the digest and role-key functions. Returns the kept files and one notice per dropped copy.
export async function collapseSameContent({ files, roleChoices, savedRows = [], digest, keyOf, notes = {}, touched = new Set() }) {
  const survivors = new Map();
  for (const row of savedRows) if (row && typeof row.sha256 === 'string' && !survivors.has(row.sha256)) survivors.set(row.sha256, { key: row.sha256, name: String(row.name ?? '') });
  const kept = [], notices = [];
  for (const file of files) {
    if (file.offline === false) { kept.push(file); continue; }
    const name = String(file.name ?? file.originalName ?? '');
    const value = await digest(file);
    if (value == null) { kept.push(file); continue; }
    const prior = survivors.get(value);
    if (!prior) { survivors.set(value, { key: keyOf(file), name }); kept.push(file); continue; }
    const dropKey = keyOf(file), dropped = roleChoices[dropKey];
    let roleNote = '';
    if (dropped !== undefined) {
      if (roleChoices[prior.key] === undefined && !touched.has(prior.key)) { roleChoices[prior.key] = dropped; roleNote = ' Its chosen role now applies to the kept copy.'; }
      else if (roleChoices[prior.key] !== dropped) roleNote = ' The kept copy keeps its own role.';
      delete roleChoices[dropKey];
    }
    (notes[prior.key] ??= []).push(name);
    notices.push({ dropped: name, kept: prior.name, key: prior.key, roleNote });
  }
  return { files: kept, notices };
}
