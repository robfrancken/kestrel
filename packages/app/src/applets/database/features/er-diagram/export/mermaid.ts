import type { DiagramModel } from '../model/model';

// The diagram as Mermaid text (WP 5.8 plan §2.8, plan Q3): an `erDiagram` of the tables read, with their columns and
// keys. Every name, type and key name is cut down to [A-Za-z0-9_] (a leading digit gets `t_`), so no server string can
// add a line, a comment (`%%`), a directive (`%%{init}%%`) or a block; names that then collide get `_2`, `_3`. Stubs
// (tables that weren't read) and their keys are left out. Line shapes follow Mermaid's erDiagram grammar.

/** A name Mermaid's grammar takes as an entity, attribute or type name. */
export function mermaidName(text: string): string {
  const cut = text.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(cut) ? cut : `t_${cut}`;
}

/** `mermaidName(text)`, numbered when `used` already holds it; adds the result to `used`. */
function unique(text: string, used: Set<string>): string {
  const base = mermaidName(text);
  let name = base;
  for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
  used.add(name);
  return name;
}

export function mermaidText(model: DiagramModel): string {
  const names = new Map<string, string>();
  const used = new Set<string>();
  const lines = ['erDiagram'];
  for (const table of model.tables) {
    if (table.stub) continue;
    const name = unique(table.ref.name, used);
    names.set(table.key, name);
    if (table.columns.length === 0) {
      lines.push(`    ${name}`);
      continue;
    }
    lines.push(`    ${name} {`);
    const columns = new Set<string>();
    for (const column of table.columns) {
      const keys = [
        column.primaryKey ? 'PK' : '',
        column.foreignKey ? 'FK' : '',
        column.unique ? 'UK' : '',
      ].filter((k) => k !== '');
      const attribute = `        ${mermaidName(column.dataType)} ${unique(column.name, columns)}`;
      lines.push(keys.length > 0 ? `${attribute} ${keys.join(', ')}` : attribute);
    }
    lines.push('    }');
  }
  for (const edge of model.edges) {
    const parent = names.get(edge.to.key);
    const child = names.get(edge.from.key);
    if (parent === undefined || child === undefined) continue;
    const ends = `${edge.optional ? '|o' : '||'}--${edge.many ? 'o{' : 'o|'}`;
    lines.push(`    ${parent} ${ends} ${child} : ${mermaidName(edge.name)}`);
  }
  return `${lines.join('\n')}\n`;
}
