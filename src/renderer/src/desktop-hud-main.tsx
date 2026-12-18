import './assets/main.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DesktopControlHud } from './components/desktop-hud/DesktopControlHud'

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <DesktopControlHud />
  </StrictMode>
)
