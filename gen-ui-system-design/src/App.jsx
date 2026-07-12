import { Navigate, Route, Routes } from "react-router-dom";
import "@xyflow/react/dist/style.css";
import HomePage from "./pages/HomePage.jsx";
import ProjectPage from "./pages/ProjectPage.jsx";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/project/:projectId" element={<ProjectPage />} />
      {/* Legacy entry point from older bookmarks and the codeflow launcher. */}
      <Route path="/function-flow" element={<Navigate to="/" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
