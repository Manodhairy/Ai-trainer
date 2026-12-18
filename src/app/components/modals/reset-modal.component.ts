import { Component, EventEmitter, Output } from '@angular/core';

@Component({
  selector: 'app-reset-modal',
  standalone: true,
  imports: [],
  templateUrl: './reset-modal.component.html',
  styleUrl: './reset-modal.component.scss',
})
export class ResetModalComponent {
  @Output() close = new EventEmitter<void>();
  @Output() confirmReset = new EventEmitter<void>();
}
