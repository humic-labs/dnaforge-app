const fs = require('node:fs');
const path = require('node:path');

function notebookStructureUiProfile(root = process.cwd()) {
  const panelPath = path.join(
    root,
    'apps/desktop/src/features/page/embeds/structure3d/components/Structure3dPanel.tsx'
  );
  if (fs.existsSync(panelPath)) {
    const source = fs.readFileSync(panelPath, 'utf8');
    if (source.includes('Show sequence')) return 'collapsible';
  }
  return 'always-visible';
}

exports.notebookStructureUiProfile = notebookStructureUiProfile;
