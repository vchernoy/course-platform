import { createRoot } from "react-dom/client";
import { RecordingUploads } from "../../components/admin/RecordingUploads";

// Two modules without a recording. The server (/api/recording-upload) and Bunny are answered by the test.
createRoot(document.querySelector("#root")!).render(
  <>
    <a href="/students">Students</a>
    <RecordingUploads offering="course-a" emptySlots={[{ slot: "lesson-01-recording", title: "Lesson 1 · Intro" }, { slot: "lesson-02-recording", title: "Lesson 2" }]} />
  </>
);
