import { Route, Routes } from "react-router-dom";
import { LeadsScreen } from "./screens/LeadsScreen";
import { DialerScreen } from "./screens/DialerScreen";

export function App() {
  return (
    <Routes>
      <Route path="/" element={<LeadsScreen />} />
      <Route path="/sessions/:id" element={<DialerScreen />} />
    </Routes>
  );
}
