import { useEffect, useState } from 'react'
import { getToken, listDriverDocuments, uploadDriverDocument } from './api'

// Driver document slots. Files go to the Driver server only (private
// storage); the driver never receives a storage URL. Admin views them
// in Staff → Admin → Drivers → View documents.
export const DRIVER_DOCUMENTS = [
  { type: 'profile_photo', label: 'Profile photo' },
  { type: 'nric_front', label: 'NRIC / ID — front' },
  { type: 'nric_back', label: 'NRIC / ID — back' },
  { type: 'licence_front', label: 'Driving licence — front' },
  { type: 'licence_back', label: 'Driving licence — back' },
  { type: 'vehicle_insurance', label: 'Vehicle insurance' },
  { type: 'vehicle_registration', label: 'Vehicle registration / log card' },
  { type: 'vehicle_photo', label: 'Vehicle photo (plate visible)' },
]

const MAX_BYTES = 8 * 1024 * 1024

// Images are downscaled to JPEG (max 1600px) so sign-up with several
// documents stays small; PDFs are sent as-is.
export async function fileToDocumentPayload(file) {
  if (!file) throw new Error('No file chosen.')
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) {
    if (file.size > MAX_BYTES) throw new Error('That PDF is too large (max 8 MB).')
    const dataUrl = await readAsDataUrl(file)
    return { dataBase64: dataUrl, mimeType: 'application/pdf', name: file.name }
  }
  if (!/^image\//.test(file.type)) {
    throw new Error('Please choose a photo (JPG/PNG) or a PDF.')
  }
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) throw new Error('That photo format is not supported — please retake it.')
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const dataUrl = canvas.toDataURL('image/jpeg', 0.82)
  return { dataBase64: dataUrl, mimeType: 'image/jpeg', name: file.name }
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not read that file.'))
    reader.readAsDataURL(file)
  })
}

function DocumentRow({ label, status, busy, onPick, onRemove }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 border-b border-gray-100 last:border-0">
      <div className="min-w-0">
        <div className="text-sm font-semibold text-gray-900">{label}</div>
        <div className={`text-xs ${status.tone}`}>{status.text}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {onRemove && (
          <button type="button" onClick={onRemove} className="text-xs font-semibold text-red-600">
            Remove
          </button>
        )}
        <label className="cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800">
          {busy ? 'Uploading…' : status.action}
          <input
            type="file"
            accept="image/*,.pdf,application/pdf"
            className="hidden"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) onPick(file)
            }}
          />
        </label>
      </div>
    </div>
  )
}

// Sign-up step: pick files locally; they upload with the sign-up.
// Optional here — anything missing can be added later in Profile, and
// the admin sees exactly which documents are missing before approving.
export function SignupDocumentFields({ documents, onChange }) {
  const [error, setError] = useState('')
  const [busyType, setBusyType] = useState('')
  const pick = async (type, file) => {
    setError('')
    setBusyType(type)
    try {
      const payload = await fileToDocumentPayload(file)
      onChange({ ...documents, [type]: payload })
    } catch (err) {
      setError(err.message)
    } finally {
      setBusyType('')
    }
  }
  return (
    <div>
      <p className="text-sm text-gray-700 mb-2">
        Upload your documents so staff can verify and approve you faster.
        You can skip and add them later in Profile — missing documents are
        shown to the admin.
      </p>
      {error && <p className="text-sm text-red-700 mb-2">{error}</p>}
      {DRIVER_DOCUMENTS.map((d) => {
        const picked = documents[d.type]
        return (
          <DocumentRow
            key={d.type}
            label={d.label}
            busy={busyType === d.type}
            status={picked
              ? { text: `Selected: ${picked.name || 'photo'}`, tone: 'text-green-700', action: 'Change' }
              : { text: 'Missing', tone: 'text-gray-500', action: 'Upload' }}
            onPick={(file) => pick(d.type, file)}
            onRemove={picked ? () => {
              const next = { ...documents }
              delete next[d.type]
              onChange(next)
            } : null}
          />
        )
      })}
    </div>
  )
}

// Profile section: uploaded/missing status from the server, upload or
// replace each document. Existing drivers use this to add documents.
export function ProfileDocuments() {
  const [statuses, setStatuses] = useState(null) // null = loading
  const [setupRequired, setSetupRequired] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyType, setBusyType] = useState('')

  const load = async () => {
    try {
      const data = await listDriverDocuments(getToken())
      setStatuses(data.documents || [])
      setSetupRequired(Boolean(data.setupRequired))
    } catch (err) {
      setError(err.message)
      setStatuses([])
    }
  }
  useEffect(() => { load() }, [])

  const pick = async (type, label, file) => {
    setError('')
    setNotice('')
    setBusyType(type)
    try {
      const payload = await fileToDocumentPayload(file)
      const data = await uploadDriverDocument(getToken(), type, payload)
      setStatuses(data.documents || [])
      setSetupRequired(false)
      setNotice(`${label} uploaded.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusyType('')
    }
  }

  const byType = Object.fromEntries((statuses || []).map((s) => [s.type, s]))
  const uploadedCount = DRIVER_DOCUMENTS.filter((d) => byType[d.type]?.uploaded).length
  return (
    <div className="rounded-2xl bg-white border border-gray-200 p-4">
      <div className="flex items-center justify-between">
        <div className="font-bold">My documents</div>
        <span className="text-xs font-semibold text-gray-500">
          {statuses === null ? 'Loading…' : `${uploadedCount}/${DRIVER_DOCUMENTS.length} uploaded`}
        </span>
      </div>
      <p className="text-xs text-gray-500 mt-1">
        Staff check these documents before approving you. Photos or PDF.
      </p>
      {setupRequired && (
        <p className="text-sm text-amber-700 mt-2">
          Document upload is not set up yet — please try again later.
        </p>
      )}
      {error && <p className="text-sm text-red-700 mt-2">{error}</p>}
      {notice && <p className="text-sm text-green-700 mt-2">{notice}</p>}
      <div className="mt-1">
        {DRIVER_DOCUMENTS.map((d) => {
          const s = byType[d.type]
          return (
            <DocumentRow
              key={d.type}
              label={d.label}
              busy={busyType === d.type}
              status={s?.uploaded
                ? {
                    text: `Uploaded${s.uploadedAt ? ` ${new Date(s.uploadedAt).toLocaleDateString('en-SG')}` : ''}`,
                    tone: 'text-green-700',
                    action: 'Replace',
                  }
                : { text: 'Missing', tone: 'text-red-600', action: 'Upload' }}
              onPick={(file) => pick(d.type, d.label, file)}
            />
          )
        })}
      </div>
    </div>
  )
}
