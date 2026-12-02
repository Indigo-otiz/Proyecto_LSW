import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

// Production-only public shell. API data and private credentials never enter this cache.
if ((import.meta as {env?:{PROD?:boolean}}).env?.PROD && 'serviceWorker' in navigator) {
 window.addEventListener('load',()=>{void navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'}).catch(()=>console.warn('Modo instalable no disponible; la aplicación sigue en línea.'));});
}
