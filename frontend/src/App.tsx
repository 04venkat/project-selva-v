import { BrowserRouter, Route, Routes } from 'react-router'
import { Layout } from './components/Layout'
import { CalendarPage } from './pages/CalendarPage'
import { HeritagePage } from './pages/HeritagePage'
import { HomePage } from './pages/HomePage'
import { ManageBookingPage } from './pages/ManageBookingPage'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="heritage" element={<HeritagePage />} />
          <Route path="calendar" element={<CalendarPage />} />
          <Route path="darshan" element={<ManageBookingPage />} />
          <Route
            path="*"
            element={
              <div className="space-y-4">
                <h1 className="font-display text-4xl">Page not found</h1>
                <p className="text-ink-2">The page you asked for is not here.</p>
              </div>
            }
          />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
