import { Route, Routes } from "react-router-dom";
import Layout from "./Layout";
import Home from "./pages/Home";
import CreateSession from "./pages/CreateSession";
import SessionDashboard from "./pages/SessionDashboard";
import RegisterStudents from "./pages/RegisterStudents";
import JoinSession from "./pages/JoinSession";
import RegisterSelf from "./pages/RegisterSelf";
import TakeTest from "./pages/TakeTest";
import ResultsPage from "./pages/ResultsPage";
import CertificatePage from "./pages/CertificatePage";

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Home />} />
        <Route path="/create" element={<CreateSession />} />
        <Route path="/join" element={<JoinSession />} />
        <Route path="/session/:pda" element={<SessionDashboard />} />
        <Route path="/session/:pda/register" element={<RegisterStudents />} />
        <Route path="/session/:pda/join" element={<RegisterSelf />} />
        <Route path="/session/:pda/take" element={<TakeTest />} />
        <Route path="/session/:pda/results" element={<ResultsPage />} />
        <Route path="/session/:pda/certificate" element={<CertificatePage />} />
      </Route>
    </Routes>
  );
}
