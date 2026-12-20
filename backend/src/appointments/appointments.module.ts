import { Module } from '@nestjs/common';
import { AppointmentMailer } from './appointment-mailer.service';
import { AppointmentsController } from './appointments.controller';
import { AppointmentsService } from './appointments.service';

@Module({
  controllers: [AppointmentsController],
  providers: [AppointmentsService, AppointmentMailer],
  exports: [AppointmentsService],
})
export class AppointmentsModule {}
