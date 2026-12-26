import { join } from 'node:path'

const WINDOWS = process.env['SystemRoot'] ?? 'C:\\Windows'

/** Always by full path. Given only a name, Windows looks in the current folder first. */
export const systemTool = (name: string): string => join(WINDOWS, 'System32', name)

export const POWERSHELL = systemTool('WindowsPowerShell\\v1.0\\powershell.exe')

/** First line of every script. PowerShell would otherwise load modules from the user's Documents folder. */
export const OWN_MODULES = "$env:PSModulePath=[Environment]::SystemDirectory+'\\WindowsPowerShell\\v1.0\\Modules'\n"
