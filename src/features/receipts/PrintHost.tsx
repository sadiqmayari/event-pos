import { createPortal } from 'react-dom'
import { usePrintJob, usePrinterConfig } from './printer'
import { ReceiptView } from './ReceiptView'

/** Hidden on screen; during browser printing it is the only thing printed (see index.css). */
export function PrintHost() {
  const { doc, paper } = usePrintJob()
  const printWidth = usePrinterConfig((c) => c.printWidth)
  const full = paper === 80 ? 72 : 48
  // narrower printable strip: scale the whole receipt down and keep it at the left edge
  const zoom = printWidth && printWidth < full ? printWidth / full : null
  return createPortal(
    <div id="print-root">
      {/* page size (roll width × receipt height) is set by setPrintPageSize() just before printing */}
      {doc && (zoom
        ? <div className="receipt-zoom" style={{ zoom, width: `${full}mm` }}><ReceiptView doc={doc} paper={paper} /></div>
        : <ReceiptView doc={doc} paper={paper} />)}
    </div>,
    document.body,
  )
}
