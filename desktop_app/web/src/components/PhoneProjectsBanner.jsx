import React, { useEffect, useState } from "react";

// Says once which projects a paired phone added, and puts them in the sidebar.
export default function PhoneProjectsBanner({ projects, saveProject, shown, tellBackend }) {
  const [told, setTold] = useState([]);
  const news = projects.filter((project) => !told.includes(project.path));
  const key = news.map((project) => project.path).join("\n");

  useEffect(() => {
    if (key) key.split("\n").forEach(saveProject);
  // saveProject is recreated each render; a new project is what counts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!news.length || !shown) return null;
  const dismiss = () => {
    setTold((current) => [...current, ...news.map((project) => project.path)]);
    void tellBackend(news.map((project) => project.path));
  };
  return (
    <div className="phone-projects-banner" role="status">
      <span title={key}>Added from your phone: {news.map((project) => project.name).join(", ")}</span>
      <button type="button" className="secondary-button" onClick={dismiss}>OK</button>
    </div>
  );
}
