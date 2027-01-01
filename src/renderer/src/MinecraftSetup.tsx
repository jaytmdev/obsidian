import { useState, type ReactNode } from 'react'
import { MINECRAFT_LOADERS, type MinecraftLoader, type MinecraftSetup } from '../../shared/mods'
import { t } from './i18n'
import { LOADER_NAMES } from './mods-view'
import { useAttempt } from './ui'

/** As Minecraft writes its versions: 1.21 or 1.20.1. */
export const isGameVersion = (text: string): boolean => /^\d+\.\d+(\.\d+)?$/.test(text.trim())

interface Props {
  gameId: string
  setup: MinecraftSetup
  disabled: boolean
  onSaved: (setup: MinecraftSetup) => void
}

/** Asks where Minecraft's mods go and which loader and version they have to fit. */
export function MinecraftSetupForm({ gameId, setup, disabled, onSaved }: Props): ReactNode {
  const attempt = useAttempt()
  const [folder, setFolder] = useState(setup.folder ?? setup.usualFolder)
  const [loader, setLoader] = useState<MinecraftLoader | ''>(setup.loader ?? setup.detected?.loader ?? '')
  const [gameVersion, setGameVersion] = useState(setup.gameVersion ?? setup.detected?.gameVersion ?? '')
  const [busy, setBusy] = useState(false)
  const { detected } = setup

  const choose = (): void =>
    void attempt(async () => {
      const picked = await window.obsidian.pick('folder')
      if (picked) setFolder(picked)
    })
  const save = async (): Promise<void> => {
    if (!loader) return
    setBusy(true)
    await attempt(async () => onSaved(await window.obsidian.setMinecraft(gameId, { folder, loader, gameVersion: gameVersion.trim() })))
    setBusy(false)
  }

  return (
    <div className="minecraft-setup">
      <p className="hint">{t('mods.minecraft.intro')}</p>
      <div className="field" role="group" aria-label={t('mods.minecraft.folder')}>
        {t('mods.minecraft.folder')}
        <span className="save-path">{folder}</span>
        <div className="row wrap">
          <button className="btn small" disabled={busy || disabled} onClick={choose}>{t('saves.choose')}</button>
        </div>
      </div>
      <label className="field">
        {t('mods.minecraft.loader')}
        <select value={loader} disabled={busy || disabled} onChange={(e) => setLoader(e.target.value as MinecraftLoader | '')}>
          <option value="" disabled>{t('mods.minecraft.loader')}</option>
          {MINECRAFT_LOADERS.map((id) => <option key={id} value={id}>{LOADER_NAMES[id]}</option>)}
        </select>
      </label>
      <label className="field">
        {t('mods.minecraft.version')}
        <input value={gameVersion} disabled={busy || disabled} maxLength={12} spellCheck={false} placeholder={t('mods.minecraft.versionHint')} onChange={(e) => setGameVersion(e.target.value)} />
      </label>
      {detected && (detected.loader !== loader || detected.gameVersion !== gameVersion.trim()) && (
        <div className="row wrap">
          <small className="hint">{t('mods.minecraft.detected', { loader: LOADER_NAMES[detected.loader], version: detected.gameVersion })}</small>
          <button className="btn small" disabled={busy || disabled} onClick={() => { setLoader(detected.loader); setGameVersion(detected.gameVersion) }}>{t('mods.minecraft.useDetected')}</button>
        </div>
      )}
      <div className="row wrap">
        <button className="btn primary" disabled={busy || disabled || !loader || !isGameVersion(gameVersion)} onClick={() => void save()}>{t('mods.minecraft.save')}</button>
      </div>
    </div>
  )
}
