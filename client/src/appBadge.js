// Job-count badge + native bridge (2026-12-30, Lalamove-style).
// Installed PWA: Badging API. Android wrapper: SGDeliveryAndroid bridge
// posts a notification whose number launchers show on the icon, and a
// foreground watcher polls while On Duty so new jobs alert in background.
export function badgeCount(count){const n=Math.max(0,Math.floor(Number(count)||0));return n}
export async function updateAppBadge(count){
  const n=badgeCount(count)
  try{document.title=n>0?`(${n}) SG Delivery — Driver`:'SG Delivery — Driver'}catch{}
  try{
    if('setAppBadge' in navigator){ if(n>0) await navigator.setAppBadge(n); else if('clearAppBadge' in navigator) await navigator.clearAppBadge() }
  }catch{}
  try{window.SGDeliveryAndroid?.setJobBadge?.(n)}catch{}
  return n
}
export function androidNotify(title,body,count){
  try{
    if(window.SGDeliveryAndroid?.notifyNewJob){window.SGDeliveryAndroid.notifyNewJob(String(title),String(body),badgeCount(count));return true}
  }catch{}
  return false
}
export function requestAndroidNotifications(){
  try{window.SGDeliveryAndroid?.requestNotifications?.()}catch{}
}
export function syncAndroidJobWatcher(token,onDuty){
  try{
    if(onDuty&&token) window.SGDeliveryAndroid?.startJobWatcher?.(String(token))
    else window.SGDeliveryAndroid?.stopJobWatcher?.()
  }catch{}
}
