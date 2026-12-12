import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@openuidev/react-ui/styles/index.css';
import '@xyflow/react/dist/style.css';
import './styles/app.css';
import './styles/tailwind.css';
import './styles/flagship.css';
import './styles/flow.css';
import './styles/workflow.css';
import './styles/security.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
