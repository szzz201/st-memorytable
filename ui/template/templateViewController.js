import { DRAWING_TABLE } from '../../settings/drawingTable.js';
import { renderDrawingTableHtml } from './templateView.js';

export function render() {
    document.getElementById('memorytable_template_view').innerHTML = renderDrawingTableHtml(DRAWING_TABLE);
}
